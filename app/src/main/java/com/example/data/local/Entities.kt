package com.example.data.local

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(tableName = "cashboxes")
data class CashboxEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String
)

@Entity(
    tableName = "movements",
    indices = [
        Index(value = ["cashbox"], name = "idx_mov_cashbox"),
        Index(value = ["txDate"], name = "idx_mov_tx_date"),
        Index(value = ["reference"], name = "idx_mov_ref")
    ]
)
data class MovementEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val txDate: String,
    val cashbox: String,
    val currency: String, // SDG, EGP, USD
    val direction: String, // وارد, منصرف
    val amount: Double,
    val description: String,
    val reference: String,
    val createdBy: String = "المدير",
    val createdAt: Long = System.currentTimeMillis(),
    val cloudDocId: String = "",
    val syncUuid: String = "",
    val updatedAt: Long = 0L,
    val status: String = "active",
    val reversedByRef: String = "",
    val reversalReason: String = "",
    val syncStatus: String = "SYNCED"
)

@Entity(tableName = "transfers")
data class TransferEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val reference: String,
    val txDate: String,
    val sourceCashbox: String,
    val destinationCashbox: String,
    val sourceCurrency: String,
    val destinationCurrency: String,
    val sourceAmount: Double,
    val rate: Double,
    val destinationAmount: Double,
    val description: String,
    val halfaInvoiceId: Long? = null,
    val halfaAmount: Double? = null,
    val createdBy: String = "المدير",
    val createdAt: Long = System.currentTimeMillis(),
    val status: String = "active",
    val reversedByRef: String = "",
    val reversalReason: String = "",
    val syncStatus: String = "SYNCED"
)

@Entity(tableName = "daily_closings")
data class DailyClosingEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val closeDate: String,
    val cashbox: String,
    val currency: String,
    val bookBalance: Double,
    val countedBalance: Double,
    val difference: Double,
    val notes: String = "",
    val preparedBy: String = "المدير",
    val status: String = "closed", // closed, reopened
    val closedAt: Long = System.currentTimeMillis()
)

@Entity(tableName = "customers")
data class CustomerEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val phone: String = "",
    val address: String = "",
    val notes: String = "",
    val active: Boolean = true,
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(tableName = "invoices")
data class InvoiceEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val invoiceNo: String,
    val customerId: Long,
    val customerName: String,
    val invoiceDate: String,
    val currency: String,
    val subtotal: Double,
    val discount: Double,
    val total: Double,
    val notes: String = "",
    val status: String = "active", // active, cancelled
    val cancelReason: String? = null,
    val createdBy: String = "المدير",
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(tableName = "invoice_items")
data class InvoiceItemEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val invoiceId: Long,
    val description: String,
    val quantity: Double,
    val unitPrice: Double,
    val lineTotal: Double,
    val productId: Long? = null,
    val warehouseId: Long? = null
)

@Entity(tableName = "invoice_payments")
data class InvoicePaymentEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val invoiceId: Long,
    val payDate: String,
    val cashbox: String,
    val amount: Double,
    val note: String = "",
    val status: String = "active", // active, reversed
    val reversalReason: String? = null,
    val createdBy: String = "المدير",
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(tableName = "warehouses")
data class WarehouseEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val active: Boolean = true,
    val currency: String = "SDG", // SDG or EGP
    val linkedCashbox: String = "خزنة السودان",
    val warehouseType: String = "مبيعات", // مبيعات, داخل المصنع/إنتاج, مواد خام
    val warehouseClass: String = "SALES", // RAW_MATERIALS, FINISHED_GOODS, SALES
    val code: String = "",
    val branch: String = "",
    val allowDirectSales: Boolean = true,
    val allowProductionReceipt: Boolean = false,
    val syncUuid: String = "",
    val updatedAt: Long = 0L,
    val recordVersion: Int = 1,
    val deviceId: String = ""
)

fun WarehouseEntity.isFactory(): Boolean {
    return name.contains("مصر") || name.contains("المصنع") || name.contains("القاهرة") || currency.equals("EGP", ignoreCase = true)
}

fun WarehouseEntity.resolveWarehouseClass(): WarehouseClass {
    val explicit = warehouseClass.trim().uppercase()
    if (explicit == WarehouseClass.RAW_MATERIALS.name) return WarehouseClass.RAW_MATERIALS
    if (explicit == WarehouseClass.FINISHED_GOODS.name) return WarehouseClass.FINISHED_GOODS
    val typeClean = warehouseType.trim()
    val nameClean = name.trim()
    return when {
        typeClean.contains("مواد خام") || typeClean.equals("raw", ignoreCase = true) ||
            nameClean.contains("المواد الخام") || nameClean.contains("مواد خام") -> WarehouseClass.RAW_MATERIALS
        typeClean.contains("إنتاج") || typeClean.contains("انتاج") || typeClean.equals("finished", ignoreCase = true) ||
            nameClean.contains("الإنتاج التام") || nameClean.contains("الانتاج التام") -> WarehouseClass.FINISHED_GOODS
        else -> WarehouseClass.SALES
    }
}

fun WarehouseEntity.resolveCurrency(): String {
    return if (isFactory()) "EGP" else currency.ifBlank { "SDG" }
}

fun WarehouseEntity.resolveLinkedCashbox(): String {
    if (linkedCashbox.isNotBlank() && linkedCashbox != "خزنة عامة") return linkedCashbox
    return when {
        name.contains("حلفا") -> "خزنة حلفا"
        name.contains("عطبرة") -> "خزنة عطبرة"
        isFactory() -> "خزنة مصر"
        else -> "خزنة السودان"
    }
}

@Entity(tableName = "products")
data class ProductEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val sku: String,
    val name: String,
    val category: String = "بوهيات",
    val unit: String = "كرتونة",
    val purchasePrice: Double = 0.0,
    val salePrice: Double = 0.0, // SDG for Sudan/Halfa
    val salePriceEgp: Double = 0.0, // EGP for Factory/Egypt
    val minimumStock: Double = 10.0,
    val packageWeight: String = "900", // 250, 900, جالون, ربع
    val paintColor: String = "أبيض", // أبيض، ألوان، فضي، ذهبي، ورنيش
    val active: Boolean = true,
    val syncUuid: String = "",
    val updatedAt: Long = 0L,
    val recordVersion: Int = 1,
    val deviceId: String = ""
)

fun InvoicePaymentEntity.resolvePaymentCurrency(invoiceCurrency: String = "SDG"): String {
    return when {
        note.contains("[EGP]", ignoreCase = true) -> "EGP"
        note.contains("[USD]", ignoreCase = true) -> "USD"
        note.contains("[SDG]", ignoreCase = true) -> "SDG"
        cashbox.contains("مصر") || cashbox.contains("القاهرة") || cashbox.contains("EGP", ignoreCase = true) -> "EGP"
        cashbox.contains("دولار") || cashbox.contains("USD", ignoreCase = true) -> "USD"
        cashbox.contains("سودان") || cashbox.contains("خرطوم") || cashbox.contains("حلفا") || cashbox.contains("عطبرة") -> "SDG"
        else -> invoiceCurrency.ifBlank { "SDG" }
    }
}

fun ProductEntity.getEffectiveSalePrice(currency: String): Double {
    return if (currency.equals("EGP", ignoreCase = true)) {
        if (salePriceEgp > 0.0) salePriceEgp else 0.0
    } else {
        if (salePrice > 0.0) salePrice else 0.0
    }
}

@Entity(tableName = "stock_moves")
data class StockMoveEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val warehouseId: Long,
    val productId: Long,
    val quantity: Double,
    val kind: String, // IN, OUT, SALE, RETURN
    val invoiceId: Long? = null,
    val note: String = "",
    val createdBy: String = "المدير",
    val createdAt: Long = System.currentTimeMillis(),
    val batchNumber: String = "",
    val syncUuid: String = "",
    val recordVersion: Int = 1,
    val deviceId: String = "",
    val status: String = "active",
    val reversalReason: String = "",
    val syncStatus: String = "SYNCED"
)

@Entity(tableName = "factory_items")
data class FactoryItemEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val unit: String,
    val category: String, // raw, finished, empty
    val itemCode: String = "",
    val unitCostEgp: Double = 0.0,
    val minStock: Double = 0.0,
    val maxStock: Double = 0.0,
    val batchTrackingRequired: Boolean = false,
    val syncUuid: String = "",
    val updatedAt: Long = 0L,
    val recordVersion: Int = 1,
    val deviceId: String = "",
    val supplierName: String = "",
    val lastPurchasePrice: Double = 0.0,
    val lastPriceCurrency: String = "EGP",
    val lastPriceUpdatedAt: Long = 0L,
    val density: Double = 1.0,
    val solidsPercent: Double = 100.0
)

@Entity(tableName = "factory_machines")
data class FactoryMachineEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String
)

@Entity(tableName = "factory_moves")
data class FactoryMoveEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val moveDate: String,
    val kind: String,
    val itemId: Long,
    val itemName: String,
    val qty: Double,
    val machineId: Long? = null,
    val machineName: String? = null,
    val batch: String = "",
    val note: String = "",
    val actor: String = "مهندس الإنتاج",
    val counterparty: String = "",
    val linked: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val syncUuid: String = "",
    val recordVersion: Int = 1,
    val deviceId: String = ""
)

@Entity(tableName = "halfa_invoices")
data class HalfaInvoiceEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val invoiceNo: String,
    val invoiceDate: String,
    val cashbox: String = "خزنة مصر",
    val currency: String = "EGP",
    val warehouseId: Long,
    val productId: Long,
    val productName: String,
    val quantity: Double,
    val unitPrice: Double,
    val total: Double,
    val factoryMoveId: Long? = null,
    val note: String = "",
    val status: String = "active", // active, cancelled
    val createdBy: String = "مسؤول التحميل",
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(tableName = "poster_prices")
data class PosterPriceEntity(
    @PrimaryKey val id: String, // e.g. "900_أبيض" or "900_أبيض_EGP"
    val weight: String, // 250, 900
    val kind: String,   // أبيض، ألوان، فضي، ذهبي، ورنيش
    val price: Long,
    val priceEgp: Long = 0L,
    val currency: String = "SDG"
)

@Entity(tableName = "audit_log")
data class AuditLogEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val username: String,
    val action: String,
    val detail: String,
    val timestamp: Long = System.currentTimeMillis()
)

@Entity(tableName = "user_accounts")
data class UserAccountEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val userCode: String,
    val fullName: String,
    val username: String,
    val phoneOrEmail: String = "",
    val pinOrPassword: String = "1234",
    val role: String,
    val branch: String,
    val permissions: String,
    val serverSyncToken: String,
    val remoteServerId: String = "",
    val syncStatus: String = "READY_FOR_SYNC", // READY_FOR_SYNC, PENDING_LINK, LINKED
    val serverEndpoint: String = "https://firestore.googleapis.com/v1",
    val isCurrentSession: Boolean = false,
    val active: Boolean = true,
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(tableName = "lab_formulations")
data class FormulationEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val formulaNo: String, // e.g. "PMP-LAB-2026-001"
    val productName: String,
    val paintType: String = "مطفي معماري (Matt)", // Gloss, Semi-Gloss, Matt, Primer, Texture, Sealer
    val baseKind: String = "أبيض",
    val targetPvc: Double = 0.0,
    val calculatedPvc: Double = 0.0,
    val cpvcEstimated: Double = 52.0,
    val totalSolidsWeight: Double = 0.0, // نسبة المواد الصلبة بالوزن %
    val totalSolidsVolume: Double = 0.0, // نسبة المواد الصلبة بالحجم %
    val totalBatchWeight: Double = 0.0, // إجمالي الوزن (كجم)
    val totalBatchVolume: Double = 0.0, // إجمالي الحجم (لتر)
    val calculatedDensity: Double = 0.0, // الكثافة النوعية (كجم/لتر)
    val totalCost: Double = 0.0, // إجمالي تكلفة الخلطة
    val costPerKg: Double = 0.0, // تكلفة الكيلو
    val ingredientsJson: String = "[]", // JSON representation of ingredients
    val technicalAnalysis: String = "",
    val notes: String = "",
    val approvedForProduction: Boolean = false,
    val createdBy: String = "مهندس المختبر الكيميائي",
    val createdAt: Long = System.currentTimeMillis(),
    val syncUuid: String = "",
    val linkedProductId: Long? = null,
    val linkedProductSku: String = "",
    val category: String = "معجونات ودهانات",
    val versionNumber: Int = 1,
    val approvalStatus: String = "DRAFT", // DRAFT, NEEDS_REVIEW, APPROVED, REJECTED, ARCHIVED
    val approvedBy: String = "",
    val approvedAt: Long = 0L,
    val historicalTotalCost: Double = 0.0,
    val historicalCostPerKg: Double = 0.0,
    val currency: String = "EGP",
    val changeReason: String = "",
    val updatedBy: String = "",
    val updatedAt: Long = 0L,
    val confidentialCiphertext: String = "",
    val isConfidentialSealed: Boolean = false
)

data class FormulationIngredient(
    val id: String = java.util.UUID.randomUUID().toString(),
    val name: String,
    val type: String, // "صبغة / ملون", "مالئ وحبيبات", "راتنج / بوليمر رابط", "مذيب / ماء", "إضافات ومساعدات"
    val weight: Double, // كجم
    val density: Double, // جم/سم³ أو كجم/لتر
    val solidsPercent: Double = 100.0, // %
    val unitCost: Double = 0.0, // تكلفة الكيلو
    val notes: String = "",
    val materialId: Long? = null,
    val itemCode: String = "",
    val unit: String = "كجم",
    val supplierName: String = ""
)

@Entity(tableName = "chemical_safety")
data class ChemicalSafetyEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val chemicalName: String,
    val commonName: String = "",
    val casNumber: String = "",
    val molecularFormula: String = "",
    val molecularWeight: Double = 0.0,
    val ghsPictograms: String = "", // Comma-separated: FLAME, CORROSIVE, TOXIC, EXCLAMATION, HEALTH_HAZARD, ENVIRONMENT
    val signalWord: String = "تحذير", // "خطر" or "تحذير"
    val hazardStatements: String = "", // H-Statements
    val precautionaryStatements: String = "", // P-Statements
    val storageConditions: String = "",
    val firstAidMeasures: String = "",
    val sdsSupplierName: String = "PMP Paints Lab Quality Registry",
    val sdsFileUrlOrUri: String = "",
    val notes: String = "",
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(tableName = "daily_production_batches")
data class ProductionBatchEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val batchNumber: String, // e.g. "PB-20261101-01"
    val productionDate: String, // e.g. "2026-11-01"
    val formulaId: Long? = null,
    val formulaNo: String = "",
    val productName: String,
    val paintType: String = "مطفي معماري (Matt)",
    val baseKind: String = "أبيض",
    val targetPvc: Double = 0.0,
    val targetWeightKg: Double = 0.0,
    val actualWeightKg: Double = 0.0,
    val targetVolumeLiters: Double = 0.0,
    val cartonsCount: Int = 0,
    val packageUnit: String = "كرتونة 900 مل",
    val machineId: Long? = null,
    val machineName: String = "",
    val qualityStatus: String = "معتمد ومطابق", // "معتمد ومطابق", "تحت الفحص المخبري", "مرفوض/معالجة"
    val measuredDensity: Double = 0.0,
    val measuredViscosity: String = "",
    val scaledIngredientsJson: String = "[]",
    val supervisorOrEngineer: String = "مهندس الإنتاج",
    val shift: String = "الوردية الصباحية",
    val notes: String = "",
    val syncStatus: String = "SYNCED",
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(
    tableName = "record_tombstones",
    indices = [
        Index(value = ["collectionName", "normalizedKey"], unique = true, name = "idx_tomb_col_key"),
        Index(value = ["collectionName"], name = "idx_tomb_col")
    ]
)
data class RecordTombstoneEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val collectionName: String,
    val normalizedKey: String,
    val entityId: String,
    val docId: String,
    val deletedAt: Long = System.currentTimeMillis(),
    val deletedBy: String = "مدير النظام"
)
