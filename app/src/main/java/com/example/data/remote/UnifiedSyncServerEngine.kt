package com.example.data.remote

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.annotation.Keep
import com.example.BuildConfig
import com.example.R
import com.example.data.local.UserAccountEntity
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.ServerTimestamp
import com.google.firebase.firestore.SetOptions
import com.google.firebase.firestore.Source
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.Date
import java.util.UUID

enum class OperationType(val value: String) {
    CREATE("create"),
    UPDATE("update"),
    DELETE("delete"),
    LIST("list"),
    GET("get"),
    WRITE("write"),
}

fun handleFirestoreError(exception: Exception, operationType: OperationType, path: String?): String {
    val auth = FirebaseAuth.getInstance()
    val currentUser = auth.currentUser

    val providerInfoList = currentUser?.providerData?.map { provider ->
        JSONObject().apply {
            put("providerId", provider.providerId)
            put("email", provider.email)
        }
    } ?: emptyList()

    val authInfoJson = JSONObject().apply {
        put("userId", currentUser?.uid)
        put("email", currentUser?.email)
        put("emailVerified", currentUser?.isEmailVerified)
        put("tenantId", currentUser?.tenantId)
        put("providerInfo", JSONArray(providerInfoList))
    }

    val errorInfoJson = JSONObject().apply {
        put("error", exception.message ?: exception.toString())
        put("operationType", operationType.value)
        put("path", path)
        put("authInfo", authInfoJson)
    }

    val jsonString = errorInfoJson.toString()
    Log.e("FirestoreError", "Firestore Error: $jsonString")
    return jsonString
}

@Keep
@IgnoreExtraProperties
data class LinkedAccountModel(
    @DocumentId
    val id: String = "",
    val userCode: String = "",
    val ownerId: String = "",
    val linkedUid: String = "",
    val clusterCode: String = UnifiedSyncServerEngine.PRIMARY_CLUSTER,
    val fullName: String = "",
    val username: String = "",
    val role: String = "",
    val branch: String = "",
    val permissions: String = "",
    val serverSyncToken: String = "",
    val active: Boolean = true,
    @ServerTimestamp
    val createdAt: Date? = null,
    @ServerTimestamp
    val updatedAt: Date? = null
) {
    fun toCreateMap(): Map<String, Any> = mapOf<String, Any?>(
        "userCode" to userCode,
        "ownerId" to ownerId,
        "linkedUid" to linkedUid,
        "clusterCode" to clusterCode,
        "fullName" to fullName,
        "username" to username,
        "role" to role,
        "branch" to branch,
        "permissions" to permissions,
        "serverSyncToken" to serverSyncToken,
        "active" to active,
        "createdAt" to (createdAt ?: FieldValue.serverTimestamp()),
        "updatedAt" to (updatedAt ?: FieldValue.serverTimestamp())
    ).filterValues { it != null }.mapValues { it.value!! }

    fun toManagerUpdateMap(): Map<String, Any> = mapOf<String, Any?>(
        "fullName" to fullName,
        "username" to username,
        "role" to role,
        "branch" to branch,
        "permissions" to permissions,
        "linkedUid" to linkedUid,
        "serverSyncToken" to serverSyncToken,
        "active" to active,
        "updatedAt" to FieldValue.serverTimestamp()
    ).filterValues { it != null }.mapValues { it.value!! }
}

@Keep
@IgnoreExtraProperties
data class SyncPlatformNode(
    @DocumentId
    val id: String = "",
    val nodeId: String = "",
    val uid: String = "",
    val platform: String = UnifiedSyncServerEngine.PLATFORM_ANDROID,
    val protocolVersion: String = UnifiedSyncServerEngine.PROTOCOL_VERSION,
    val userCode: String = "",
    val username: String = "",
    val branch: String = "",
    val appVersion: String = "",
    val deviceLabel: String = "",
    val status: String = "ONLINE",
    val active: Boolean = true,
    @ServerTimestamp
    val lastHeartbeatAt: Date? = null,
    @ServerTimestamp
    val updatedAt: Date? = null
)

@Keep
@IgnoreExtraProperties
data class CrossPlatformSyncEvent(
    @DocumentId
    val id: String = "",
    val eventId: String = "",
    val actorUid: String = "",
    val nodeId: String = "",
    val platform: String = UnifiedSyncServerEngine.PLATFORM_ANDROID,
    val protocolVersion: String = UnifiedSyncServerEngine.PROTOCOL_VERSION,
    val collection: String = "",
    val docId: String = "",
    val action: String = "UPSERT",
    val summary: String = "",
    @ServerTimestamp
    val createdAt: Date? = null
)

@Keep
@IgnoreExtraProperties
data class UnifiedSyncHealthReport(
    val ok: Boolean,
    val protocolVersion: String = UnifiedSyncServerEngine.PROTOCOL_VERSION,
    val clusterCode: String = UnifiedSyncServerEngine.PRIMARY_CLUSTER,
    val endpoint: String = UnifiedSyncServerEngine.CLOUD_SYNC_ENDPOINT,
    val activeNodeCount: Int = 0,
    val activePlatforms: List<String> = emptyList(),
    val latencyMs: Long = 0L,
    val message: String = ""
)

/**
 * Unified Cross-Platform Sync Server v2 (SYNC-V2) Engine for Android.
 *
 * Replaces all legacy V1/V16 server adapters and fake REST endpoints with a single
 * zero-trust, real-time Firestore synchronization bus shared 1:1 with the Web and
 * Windows Desktop clients under `/erp_clusters/PMP-ERP-MAIN-CLUSTER/`.
 */
class UnifiedSyncServerEngine(
    private val firestore: FirebaseFirestore,
    private val databaseId: String,
    private val appContext: Context? = null
) {
    companion object {
        private const val TAG = "UnifiedSyncServerV2"
        const val PROTOCOL_VERSION = "SYNC-V2"
        const val PRIMARY_CLUSTER = "PMP-ERP-MAIN-CLUSTER"
        const val CLOUD_SYNC_ENDPOINT = "https://firestore.googleapis.com/v1"
        const val PLATFORM_ANDROID = "ANDROID"
        const val PLATFORM_WEB = "WEB"
        const val PLATFORM_DESKTOP = "DESKTOP"
        val SUPPORTED_PLATFORMS = listOf(PLATFORM_ANDROID, PLATFORM_WEB, PLATFORM_DESKTOP)

        const val COLLECTION_LINKED_ACCOUNTS = "linked_accounts"
        const val COLLECTION_SYNC_NODES = "sync_nodes"
        const val COLLECTION_SYNC_EVENTS = "sync_events"
        const val COLLECTION_SYNC_CHECKPOINTS = "sync_checkpoints"

        private const val PREFS_NAME = "pmp_unified_sync_v2_prefs"
        private const val KEY_NODE_ID = "sync_v2_node_id"

        fun create(context: Context): UnifiedSyncServerEngine {
            val appCtx = context.applicationContext
            runCatching {
                if (FirebaseApp.getApps(appCtx).isEmpty()) {
                    FirebaseApp.initializeApp(appCtx)
                }
            }
            val dbId = appCtx.getString(R.string.firestore_database_id)
            val db = FirebaseFirestore.getInstance(dbId)
            return UnifiedSyncServerEngine(db, dbId, appCtx)
        }

        fun sanitizeDocId(raw: String, fallback: String): String {
            val clean = raw.trim().replace(Regex("[^a-zA-Z0-9_\\-]"), "-").trim('-')
            return if (clean.isNotEmpty()) clean.take(120) else fallback
        }

        fun resolveCanonicalCluster(clusterCode: String?): String {
            val trimmed = clusterCode?.trim().orEmpty()
            return if (trimmed == PRIMARY_CLUSTER) trimmed else PRIMARY_CLUSTER
        }
    }

    private val currentUid: String?
        get() = runCatching {
            val user = Firebase.auth.currentUser
            if (user != null && !user.isAnonymous) user.uid else null
        }.getOrNull()

    private fun clusterRef() = firestore.collection("erp_clusters").document(PRIMARY_CLUSTER)

    fun getOrCreateNodeId(): String {
        val prefs = appContext?.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val existing = prefs?.getString(KEY_NODE_ID, null)?.takeIf { it.isNotBlank() }
        if (existing != null) return sanitizeDocId(existing, "SYNC-NODE-ANDROID")
        val generated = sanitizeDocId(
            "SYNC-NODE-ANDROID-${UUID.randomUUID().toString().replace("-", "").take(12).uppercase()}",
            "SYNC-NODE-ANDROID"
        )
        prefs?.edit()?.putString(KEY_NODE_ID, generated)?.apply()
        return generated
    }

    private fun buildDeviceLabel(): String {
        val label = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        return label.ifBlank { "Android Client" }.take(120)
    }

    /**
     * Registers or updates this Android device's live presence in the SYNC-V2 cluster bus
     * so Web and Desktop clients can observe active devices and sync status in real time.
     */
    suspend fun registerOrHeartbeatNode(
        userCode: String = "",
        username: String = "",
        branch: String = "",
        status: String = "ONLINE"
    ): Result<String> = withContext(Dispatchers.IO) {
        val uid = currentUid
            ?: return@withContext Result.failure(IllegalStateException("يتطلب تفعيل عقدة المزامنة جلسة مصادقة سحابية نشطة."))
        val nodeId = getOrCreateNodeId()
        val path = "erp_clusters/$PRIMARY_CLUSTER/$COLLECTION_SYNC_NODES/$nodeId"
        val normalizedStatus = if (status in listOf("ONLINE", "SYNCING", "DEGRADED", "OFFLINE")) status else "ONLINE"

        return@withContext try {
            val payload = hashMapOf<String, Any>(
                "nodeId" to nodeId,
                "uid" to uid,
                "platform" to PLATFORM_ANDROID,
                "protocolVersion" to PROTOCOL_VERSION,
                "userCode" to userCode.trim().take(120),
                "username" to username.trim().take(110),
                "branch" to branch.trim().take(110),
                "appVersion" to BuildConfig.VERSION_NAME.take(60),
                "deviceLabel" to buildDeviceLabel(),
                "status" to normalizedStatus,
                "active" to true,
                "lastHeartbeatAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            clusterRef().collection(COLLECTION_SYNC_NODES)
                .document(nodeId)
                .set(payload, SetOptions.merge())
                .await()
            Result.success(nodeId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    /**
     * Streams all active Android, Web, and Desktop nodes connected to the unified SYNC-V2 cluster.
     */
    fun observeConnectedNodes(): Flow<List<SyncPlatformNode>> = callbackFlow {
        if (currentUid.isNullOrBlank()) {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val path = "erp_clusters/$PRIMARY_CLUSTER/$COLLECTION_SYNC_NODES"
        val registration = clusterRef()
            .collection(COLLECTION_SYNC_NODES)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, path)
                    return@addSnapshotListener
                }
                if (snapshot != null) {
                    val nodes = snapshot.documents.mapNotNull { doc ->
                        runCatching {
                            doc.toObject(SyncPlatformNode::class.java)?.copy(
                                id = doc.id,
                                lastHeartbeatAt = doc.getDate(
                                    "lastHeartbeatAt",
                                    DocumentSnapshot.ServerTimestampBehavior.ESTIMATE
                                ),
                                updatedAt = doc.getDate(
                                    "updatedAt",
                                    DocumentSnapshot.ServerTimestampBehavior.ESTIMATE
                                )
                            )
                        }.getOrNull()
                    }.sortedByDescending { it.lastHeartbeatAt?.time ?: it.updatedAt?.time ?: 0L }
                    trySend(nodes)
                }
            }
        awaitClose { registration.remove() }
    }

    /**
     * Publishes an immutable cross-platform sync event so Web and Desktop clients can audit
     * and track live synchronization parity across all three versions.
     */
    suspend fun publishSyncEvent(
        collection: String,
        action: String,
        docId: String = "",
        summary: String = ""
    ): Result<String> = withContext(Dispatchers.IO) {
        val uid = currentUid
            ?: return@withContext Result.failure(IllegalStateException("لا توجد جلسة سحابية نشطة لنشر حدث المزامنة."))
        val safeAction = if (action in listOf("UPSERT", "DELETE", "REVERSE", "FULL_SYNC", "HEARTBEAT")) action else "UPSERT"
        val safeCollection = collection.trim().ifBlank { "erp_cluster" }.take(80)
        val eventId = sanitizeDocId(
            "EVT-AND-${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(6).uppercase()}",
            "EVT-AND-${System.currentTimeMillis()}"
        )
        val path = "erp_clusters/$PRIMARY_CLUSTER/$COLLECTION_SYNC_EVENTS/$eventId"

        return@withContext try {
            val payload = hashMapOf<String, Any>(
                "eventId" to eventId,
                "actorUid" to uid,
                "nodeId" to getOrCreateNodeId(),
                "platform" to PLATFORM_ANDROID,
                "protocolVersion" to PROTOCOL_VERSION,
                "collection" to safeCollection,
                "docId" to docId.trim().take(150),
                "action" to safeAction,
                "summary" to summary.trim().take(380),
                "createdAt" to FieldValue.serverTimestamp()
            )
            clusterRef().collection(COLLECTION_SYNC_EVENTS)
                .document(eventId)
                .set(payload)
                .await()
            Result.success(eventId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    /**
     * Streams the latest immutable cross-platform sync events across Android, Web, and Desktop.
     */
    fun observeRecentSyncEvents(limit: Long = 25L): Flow<List<CrossPlatformSyncEvent>> = callbackFlow {
        if (currentUid.isNullOrBlank()) {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val path = "erp_clusters/$PRIMARY_CLUSTER/$COLLECTION_SYNC_EVENTS"
        val registration = clusterRef()
            .collection(COLLECTION_SYNC_EVENTS)
            .orderBy("createdAt", Query.Direction.DESCENDING)
            .limit(limit.coerceIn(1L, 100L))
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, path)
                    return@addSnapshotListener
                }
                if (snapshot != null) {
                    val events = snapshot.documents.mapNotNull { doc ->
                        runCatching {
                            doc.toObject(CrossPlatformSyncEvent::class.java)?.copy(
                                id = doc.id,
                                createdAt = doc.getDate(
                                    "createdAt",
                                    DocumentSnapshot.ServerTimestampBehavior.ESTIMATE
                                )
                            )
                        }.getOrNull()
                    }
                    trySend(events)
                }
            }
        awaitClose { registration.remove() }
    }

    /**
     * Records a collection synchronization checkpoint watermark for cross-platform parity verification.
     */
    suspend fun recordSyncCheckpoint(
        collection: String,
        recordCount: Int
    ): Result<Unit> = withContext(Dispatchers.IO) {
        val uid = currentUid
            ?: return@withContext Result.failure(IllegalStateException("لا توجد جلسة سحابية نشطة."))
        val safeCollection = sanitizeDocId(collection, "erp").take(64)
        val checkpointId = sanitizeDocId("CP-${safeCollection}-ANDROID", "CP-ANDROID")
        val path = "erp_clusters/$PRIMARY_CLUSTER/$COLLECTION_SYNC_CHECKPOINTS/$checkpointId"

        return@withContext try {
            val payload = hashMapOf<String, Any>(
                "checkpointId" to checkpointId,
                "updatedByUid" to uid,
                "nodeId" to getOrCreateNodeId(),
                "platform" to PLATFORM_ANDROID,
                "protocolVersion" to PROTOCOL_VERSION,
                "collection" to collection.trim().take(80),
                "recordCount" to recordCount.coerceAtLeast(0),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            clusterRef().collection(COLLECTION_SYNC_CHECKPOINTS)
                .document(checkpointId)
                .set(payload, SetOptions.merge())
                .await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    /**
     * Runs a cache-bypassing live server probe (Source.SERVER) against the SYNC-V2 bus.
     */
    suspend fun probeLiveServerHealth(): UnifiedSyncHealthReport = withContext(Dispatchers.IO) {
        val started = System.currentTimeMillis()
        if (currentUid.isNullOrBlank()) {
            return@withContext UnifiedSyncHealthReport(
                ok = false,
                latencyMs = System.currentTimeMillis() - started,
                message = "جلسة الربط السحابي غير نشطة حالياً"
            )
        }
        return@withContext try {
            val snap = clusterRef()
                .collection(COLLECTION_SYNC_NODES)
                .get(Source.SERVER)
                .await()
            val platforms = snap.documents
                .mapNotNull { it.getString("platform") }
                .filter { it in SUPPORTED_PLATFORMS }
                .distinct()
            val latency = (System.currentTimeMillis() - started).coerceAtLeast(1L)
            UnifiedSyncHealthReport(
                ok = true,
                activeNodeCount = snap.size(),
                activePlatforms = platforms,
                latencyMs = latency,
                message = "سيرفر الربط الموحد ($PROTOCOL_VERSION) متصل ومستقر ($databaseId)"
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val latency = (System.currentTimeMillis() - started).coerceAtLeast(1L)
            UnifiedSyncHealthReport(
                ok = false,
                latencyMs = latency,
                message = "تعذر الوصول لسيرفر الربط الموحد: ${e.message}"
            )
        }
    }

    // -------------------------------------------------------------------------
    // Unified Linked-Accounts Directory Operations (Preserves /linked_accounts)
    // -------------------------------------------------------------------------

    suspend fun createLinkedAccount(
        userCode: String,
        fullName: String,
        username: String,
        role: String,
        branch: String,
        permissions: String,
        serverSyncToken: String,
        linkedUid: String = "",
        clusterCode: String = PRIMARY_CLUSTER,
        active: Boolean = true
    ): Result<String> {
        val uid = currentUid
            ?: return Result.failure(IllegalStateException("يتطلب هذا الإجراء جلسة مصادقة سحابية نشطة"))
        val cleanCode = sanitizeDocId(userCode, "USR-SYNC")
        val targetLinkedUid = linkedUid.trim().ifBlank { uid }
        val path = "$COLLECTION_LINKED_ACCOUNTS/$cleanCode"

        return try {
            val model = LinkedAccountModel(
                id = cleanCode,
                userCode = cleanCode,
                ownerId = uid,
                linkedUid = targetLinkedUid,
                clusterCode = resolveCanonicalCluster(clusterCode),
                fullName = fullName.trim().take(120),
                username = username.trim().take(60),
                role = role.trim().take(80),
                branch = branch.trim().take(100),
                permissions = permissions.trim().ifBlank { "الخزن,المبيعات" }.take(300),
                serverSyncToken = serverSyncToken.trim().take(120),
                active = active
            )
            firestore.collection(COLLECTION_LINKED_ACCOUNTS)
                .document(cleanCode)
                .set(model.toCreateMap())
                .await()
            Result.success(cleanCode)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    suspend fun updateEmployeePermissionsInCloud(
        userCode: String,
        fullName: String,
        username: String,
        role: String,
        branch: String,
        permissions: String,
        linkedUid: String,
        serverSyncToken: String,
        active: Boolean
    ): Result<Unit> {
        val uid = currentUid
            ?: return Result.failure(IllegalStateException("يرجى تفعيل جلسة الربط السحابي أولاً"))
        val cleanCode = sanitizeDocId(userCode, "USR-SYNC")
        val path = "$COLLECTION_LINKED_ACCOUNTS/$cleanCode"

        return try {
            val model = LinkedAccountModel(
                id = cleanCode,
                userCode = cleanCode,
                ownerId = uid,
                linkedUid = linkedUid.trim().ifBlank { uid },
                fullName = fullName.trim().take(120),
                username = username.trim().take(60),
                role = role.trim().take(80),
                branch = branch.trim().take(100),
                permissions = permissions.trim().ifBlank { "الخزن" }.take(300),
                serverSyncToken = serverSyncToken.trim().take(120),
                active = active
            )
            firestore.collection(COLLECTION_LINKED_ACCOUNTS)
                .document(cleanCode)
                .update(model.toManagerUpdateMap())
                .await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    suspend fun syncLocalAccountToCloud(
        account: UserAccountEntity,
        targetLinkedUid: String = "",
        clusterCode: String = PRIMARY_CLUSTER
    ): Result<String> {
        val uid = currentUid
            ?: return Result.failure(IllegalStateException("يتطلب مزامنة الحساب جلسة مصادقة سحابية نشطة"))
        val cleanCode = sanitizeDocId(account.userCode, "USR-SYNC")
        val resolvedLinkedUid = targetLinkedUid.trim().ifBlank {
            val rawRemote = account.remoteServerId.trim()
            if (rawRemote.isNotBlank() && !rawRemote.startsWith("SYNC-NODE")) {
                rawRemote
            } else {
                uid
            }
        }
        val docRef = firestore.collection(COLLECTION_LINKED_ACCOUNTS).document(cleanCode)
        return try {
            val snapshot = docRef.get().await()
            if (snapshot.exists()) {
                updateEmployeePermissionsInCloud(
                    userCode = cleanCode,
                    fullName = account.fullName,
                    username = account.username,
                    role = account.role,
                    branch = account.branch,
                    permissions = account.permissions,
                    linkedUid = resolvedLinkedUid,
                    serverSyncToken = account.serverSyncToken,
                    active = account.active
                ).map { cleanCode }
            } else {
                createLinkedAccount(
                    userCode = cleanCode,
                    fullName = account.fullName,
                    username = account.username,
                    role = account.role,
                    branch = account.branch,
                    permissions = account.permissions,
                    serverSyncToken = account.serverSyncToken,
                    linkedUid = resolvedLinkedUid,
                    clusterCode = clusterCode,
                    active = account.active
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            createLinkedAccount(
                userCode = cleanCode,
                fullName = account.fullName,
                username = account.username,
                role = account.role,
                branch = account.branch,
                permissions = account.permissions,
                serverSyncToken = account.serverSyncToken,
                linkedUid = resolvedLinkedUid,
                clusterCode = clusterCode,
                active = account.active
            )
        }
    }

    suspend fun acknowledgeEmployeeSync(userCode: String, syncToken: String): Result<Unit> {
        val cleanCode = sanitizeDocId(userCode, "USR-SYNC")
        val path = "$COLLECTION_LINKED_ACCOUNTS/$cleanCode"
        return try {
            val updates = mapOf<String, Any>(
                "serverSyncToken" to syncToken.trim().take(120),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            firestore.collection(COLLECTION_LINKED_ACCOUNTS)
                .document(cleanCode)
                .update(updates)
                .await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    suspend fun getLinkedAccountByCode(userCode: String): Result<LinkedAccountModel> {
        val cleanCode = sanitizeDocId(userCode, "USR-SYNC")
        val path = "$COLLECTION_LINKED_ACCOUNTS/$cleanCode"
        return try {
            val snapshot = firestore.collection(COLLECTION_LINKED_ACCOUNTS)
                .document(cleanCode)
                .get()
                .await()
            val model = snapshot.toObject(LinkedAccountModel::class.java)
                ?: return Result.failure(NoSuchElementException("لم يتم العثور على الحساب السحابي ($cleanCode)"))
            Result.success(model)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.GET, path)
            Result.failure(e)
        }
    }

    suspend fun getManagedAccounts(): Result<List<LinkedAccountModel>> {
        val uid = currentUid.orEmpty()
        return try {
            val snapshot = firestore.collection(COLLECTION_LINKED_ACCOUNTS)
                .whereEqualTo("ownerId", uid)
                .get()
                .await()
            Result.success(snapshot.toObjects(LinkedAccountModel::class.java))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.LIST, COLLECTION_LINKED_ACCOUNTS)
            Result.failure(e)
        }
    }

    suspend fun getEmployeeAssignedAccounts(): Result<List<LinkedAccountModel>> {
        val uid = currentUid.orEmpty()
        return try {
            val snapshot = firestore.collection(COLLECTION_LINKED_ACCOUNTS)
                .whereEqualTo("linkedUid", uid)
                .get()
                .await()
            Result.success(snapshot.toObjects(LinkedAccountModel::class.java))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.LIST, COLLECTION_LINKED_ACCOUNTS)
            Result.failure(e)
        }
    }

    suspend fun deleteLinkedAccount(userCode: String, username: String = ""): Result<Unit> {
        val cleanCode = sanitizeDocId(userCode, "")
        val cleanUname = sanitizeDocId(username, "")
        com.example.data.local.DeletedAccountsRegistry.registerDeleted(userCode, username)

        return try {
            if (cleanCode.isNotBlank()) {
                firestore.collection(COLLECTION_LINKED_ACCOUNTS).document(cleanCode).delete().await()
                firestore.collection("deleted_accounts").document(cleanCode).set(
                    mapOf(
                        "userCode" to userCode,
                        "username" to username,
                        "deleted" to true,
                        "deletedAt" to FieldValue.serverTimestamp(),
                        "deletedBy" to (currentUid ?: "مدير النظام")
                    )
                ).await()
            }
            if (cleanUname.isNotBlank() && cleanUname != cleanCode) {
                firestore.collection(COLLECTION_LINKED_ACCOUNTS).document(cleanUname).delete().await()
                firestore.collection("deleted_accounts").document(cleanUname).set(
                    mapOf(
                        "userCode" to userCode,
                        "username" to username,
                        "deleted" to true,
                        "deletedAt" to FieldValue.serverTimestamp(),
                        "deletedBy" to (currentUid ?: "مدير النظام")
                    )
                ).await()
            }
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, "$COLLECTION_LINKED_ACCOUNTS/$cleanCode")
            Result.failure(e)
        }
    }

    fun observeManagedAccounts(): Flow<List<LinkedAccountModel>> = callbackFlow {
        val uid = currentUid
        if (uid.isNullOrBlank()) {
            val ex = FirebaseFirestoreException("User is unauthenticated", FirebaseFirestoreException.Code.PERMISSION_DENIED)
            close(ex)
            return@callbackFlow
        }
        val registration = firestore.collection(COLLECTION_LINKED_ACCOUNTS)
            .whereEqualTo("ownerId", uid)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, COLLECTION_LINKED_ACCOUNTS)
                    close(error)
                    return@addSnapshotListener
                }
                if (snapshot != null) {
                    val rawList = snapshot.toObjects(LinkedAccountModel::class.java)
                    val filtered = rawList.filterNot { acc ->
                        val isDel = com.example.data.local.DeletedAccountsRegistry.isDeleted(acc.userCode, acc.username)
                        if (isDel && acc.userCode.isNotBlank()) {
                            val clean = sanitizeDocId(acc.userCode, "")
                            if (clean.isNotBlank()) {
                                firestore.collection(COLLECTION_LINKED_ACCOUNTS).document(clean).delete()
                            }
                        }
                        isDel
                    }
                    trySend(filtered)
                }
            }
        awaitClose { registration.remove() }
    }

    fun observeAssignedAccounts(): Flow<List<LinkedAccountModel>> = callbackFlow {
        val uid = currentUid
        if (uid.isNullOrBlank()) {
            val ex = FirebaseFirestoreException("User is unauthenticated", FirebaseFirestoreException.Code.PERMISSION_DENIED)
            close(ex)
            return@callbackFlow
        }
        val registration = firestore.collection(COLLECTION_LINKED_ACCOUNTS)
            .whereEqualTo("linkedUid", uid)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, COLLECTION_LINKED_ACCOUNTS)
                    close(error)
                    return@addSnapshotListener
                }
                if (snapshot != null) {
                    val rawList = snapshot.toObjects(LinkedAccountModel::class.java)
                    val filtered = rawList.filterNot { acc ->
                        val isDel = com.example.data.local.DeletedAccountsRegistry.isDeleted(acc.userCode, acc.username)
                        if (isDel && acc.userCode.isNotBlank()) {
                            val clean = sanitizeDocId(acc.userCode, "")
                            if (clean.isNotBlank()) {
                                firestore.collection(COLLECTION_LINKED_ACCOUNTS).document(clean).delete()
                            }
                        }
                        isDel
                    }
                    trySend(filtered)
                }
            }
        awaitClose { registration.remove() }
    }
}
