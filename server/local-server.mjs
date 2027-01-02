import { inventoryOnlyView, isInventoryOnly } from "./inventory-only.mjs";
import { stopFishWorkForMutation } from "./maintenance-fish-exit.mjs";
import { businessDate } from "./business-calendar.mjs";
import { checkInventoryDraftVersion, readInventoryDraftState, versionInventoryDraft, writeInventoryDrafts } from "./inventory-draft-storage.mjs";
import { detachedHistory, appendHistory, deleteHistory, updateHistory, historyRead, loadHistory, splitHistory, replaceHistory } from "./bio-storage.mjs";
import { orderMutationResponse } from "./order-mutation-delta.mjs";
import { clientErrorText, createRuntimeMetrics, diagnosticCode, metricPath } from "./runtime-metrics.mjs";
import { preserveLegacyStockCondition, stockFeeding, stockFeedingType, stockDiseaseNote, applyStockCondition } from "./stock-condition.mjs";
import { assertBucketRecordMembers, createTreatmentBucketsHandler } from "./treatment-bucket-records.mjs";
import { createOffTankTreatmentHandler, hasOffTankTreatment, preserveServerOwnedOffTankTreatment, reconcileOffTankTreatmentLifecycle, fishRecordLocation } from "./off-tank-treatment.mjs";
import { constants as fsConstants, createReadStream, createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { extname, join, normalize, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { createBrotliCompress, createGzip, constants as zlibConstants } from "node:zlib";
import pg from "pg";
import COS from "cos-nodejs-sdk-v5";
import { bindCreatedCustomers, canServeSalesCustomers, ensureCustomerOrderOwner, createCustomerServiceHandler, initializeCustomerService, orderExemptFromMembership, miniServiceContact } from "./customer-service.mjs";
import { createMiniProgramAuth } from "./miniprogram-auth.mjs";
import { createMiniProfile, PROFILE_FIELDS } from "./mini-profile.mjs";
import { createStoredValueHandler, hasStoredValueHistory, assertNoPendingStoredValueOrder, STORED_VALUE_SCHEMA } from "./customer-stored-value.mjs";
import { createMiniMemberships, MembershipError, readMembershipBody } from "./mini-membership.mjs";
import { limitMemberMatches, normalizeMembershipRelinkRequest, normalizeMembershipRelinkReview } from "./mini-membership-relinks.mjs";
import { calculateMembershipOrderPoints, MAX_GIFT_POINTS, membershipOrderCredit } from "./mini-membership-points.mjs";
import { useOrderVoucher, releaseOrderVoucher } from "./customer-vouchers.mjs";
import { DAILY_CHECKIN_SCHEMA } from "./mini-points-activity.mjs";
import { createTrial } from "./dsh-trial.mjs";
import { createTriageTrial } from "./fish-triage-trial.mjs";
import { createFishAtlas } from "./fish-atlas.mjs";
import { GALLERY_SCHEMA } from "./fish-gallery-core.mjs";
import { createFishGallery } from "./fish-gallery.mjs";
import { localVision } from "./fish-atlas-vision.mjs";
import { createFishAnalysis } from "./fish-analysis.mjs";
import { createPointsShop, POINTS_SHOP_SCHEMA } from "./mini-points-shop.mjs";
import { canReadApproval } from "./approval-inbox.mjs";
import { REST_NOTICE, scheduleApprovalDetail, pendingScheduleApprovals } from "./schedule-notifications.mjs";
import { backfillCustomerApprovals, customerApprovalDetail, isCustomerApproval,
  pendingCustomerApprovals, POINT_NOTICE, recordCustomerApproval } from "./customer-approval-notifications.mjs";
import { normalizePointRequestReview } from "./mini-point-requests.mjs";
import { isAccountRole, normalizeAccountRole, permissionsForAccountRole } from "./account-role-rules.mjs";
import { isFinanceReviewNotification, receivesFinanceReviewNotifications } from "./finance-review-notification-rules.mjs";
import { createCloudTestRequestGuard, validateCloudTestEnvironment } from "./cloud-test-access.mjs";
import { createCloudTestMediaResolver } from "./cloud-test-media.mjs";
import { inspectPreservedVideoFile, preserveOriginalVideoRequested } from "./preserved-video-upload.mjs";
import {
  canFastRemuxWechatVideo,
  normalizeVideoTranscodePreset,
  selectWechatAudioStream,
} from "./video-upload-rules.mjs";
import { normalizeLegacyDouyinOrderRequest } from "./order-source-compat.mjs";
import { assertOrderBusinessMutationOwner, isOrderBusinessMutationOwner } from "./order-mutation-ownership.mjs";
import { createPurchaseBatchHandler, assertPurchaseBatchCostingPatch } from "./purchase-batch-api.mjs";
import { BATCH_RECEIVED_IDS_SQL, batchEditLocksForResponse } from "./purchase-batch-access-projection.mjs";
import { createScheduleHandler, STAFF_SCHEDULE_SCHEMA, startScheduleRollover } from "./staff-schedule.mjs";
import { configureStateConnection, lockOrderEdit, lockPersonnelEdit, readCancellationPanel, readCancellationHistory, readInboxCounts, readOrderPanel, readPersonalOrderTasks, readShippingPanel, saveFulfillmentEdit, saveOrderEdit, stateProjection } from "./state-projection.mjs";
import { personalOrderTasks } from "./personal-order-tasks.mjs";
import { initializeOnce, migrateCoreUploads, readStartupSection, updateStartupSection } from "./startup-state.mjs";
import { planLockedPatch } from "./locked-state-patch.mjs";
import { createSliceManifests } from "./state-slice-blocks.mjs";
import { joinInFlight, readDetachedCatalog } from "./public-catalog-read.mjs";
import { createBatchReceivingHandler } from "./purchase-batch-receiving-api.mjs";
import { preserveReceivingStockIdentity, assertGenericReceivingStockPatch } from "./purchase-batch-receiving-rules.mjs";
import { refreshBatchStockCounts as calculateBatchStockCounts, batchStockCounts } from "./batch-stock-counts.mjs";
import { assertCanUploadNewCustomerEvidence, assertNewCustomerCustomerUnchanged, canViewNewCustomerEvidence, newCustomerApprovalDetail, newCustomerApprovalVersion, newCustomerCustomerManagementBlock, planNewCustomerRequest, planNewCustomerReview } from "./new-customer-approval.mjs";
import {
  NEW_CUSTOMER_EVIDENCE_DIRECTORY, NEW_CUSTOMER_EVIDENCE_MAX_BYTES, NEW_CUSTOMER_EVIDENCE_DRAFT_TTL,
  newCustomerEvidenceId, isNewCustomerEvidenceId, newCustomerEvidencePath, isNewCustomerEvidencePath,
  newCustomerEvidenceMetadata, newCustomerEvidenceFilename, normalizeNewCustomerEvidenceIds,
  resolveNewCustomerEvidence, resolveEvidenceForSubmission, checkNewCustomerEvidenceQuota,
  evidenceIsBound, evidenceIsExpired, encryptNewCustomerEvidence, decryptNewCustomerEvidence, normalizeNewCustomerEvidenceImage,
} from "./new-customer-evidence.mjs";
import { buildNewCustomerLinkedDetail, buildMembershipCustomerDetail } from "./new-customer-linked-detail.mjs";
import { reconcileCommissionLedger, sameCommissionInputs, personalCommissionSummary, monthlyCommissionSummary, invalidateCommissionAllocations } from "./commission-ledger.mjs";
import { lossPricingSnapshot, lossStockPricingUpdate, planLossPriceUpdate } from "./stock-loss-price.mjs";
import { expectedOrderFulfillmentLocation, resolveOrderFulfillmentStock } from "./order-fulfillment-stock.mjs";
import {
  assertOrderAcquisitionTagUnchanged,
} from "./order-acquisition-tag.mjs";
import { assertOrderWholesaleTagUnchanged, initializeCreatedOrderWholesaleTag, planOrderWholesaleTag, synchronizeUpdatedOrderWholesaleTag } from "./order-wholesale-tag.mjs";
import {
  assertOrderOwnerAssignmentUnchanged, planOrderOwnerAssignment, orderOwnerAssignmentDetail,
  planOrderOwnerAssignmentDecision, ownerAssignmentNotifications, closeEndedOrderOwnerAssignments, assignmentTargetBlockedReason,
} from "./order-owner-assignment.mjs";
import {
  ORDER_SOURCE_VALUES,
  isPlatformOrderSource,
  isPlatformPaymentChannel,
  orderSourceLabel,
  platformOrderNoForOrder,
  platformOrderNoLabel,
  platformPaymentChannelForOrderSource,
} from "./order-source-rules.mjs";
import {
  calculateOrderFeeBreakdown,
  configuredOrderPackagingFee,
  normalizeExternalOrderNo,
  normalizeShippingFeeMode,
  parseDouyinSettlementCsv,
} from "./finance-utils.mjs";
import {
  matchPaymentStatement,
  parsePaymentStatementCsv,
} from "./payment-statement-utils.mjs";
import {
  configuredPaymentMethod,
  configuredPaymentMethods,
  isPaymentVerified,
  normalizePaymentChannel,
  paymentChannelLabel,
  paymentVerificationStatus,
  resolvePaymentMethodSnapshot,
  refundMethodForChannel,
  verifiedPaymentTotals,
} from "./payment-utils.mjs";
import {
  orderHasActuallyShipped,
  shipmentHasActuallyShipped,
} from "./order-refund-rules.mjs";
import {
  requiredShipMethodForOrderSource,
  shipmentLookup,
  shipmentsHavePendingActualShippingFee,
} from "./shipment-rules.mjs";
import {
  ShipmentActualShippingFeeError,
  actualShippingFeeValuesDiffer,
  normalizeOutboundActualShippingFee,
  planActualShippingFeeUpdate,
  updateLockedAppState,
} from "./shipment-actual-shipping-fee-rules.mjs";
import { shipmentPaymentGate } from "./shipment-payment-rules.mjs";
import { orderCompletionFinancialCheck, isReceiptProofImageUrl, receiptPaymentProofState, isStoredValuePayment } from "./order-completion-finance.mjs";
import { cleanupPaymentEvidenceDrafts, createPaymentProofHandler } from "./payment-proof-api.mjs";
import { createMaintenanceWorkbenchHandler } from "./maintenance-workbench.mjs";
import { createMobileMaintenanceHistoryHandler } from "./mobile-maintenance-history.mjs";
import { createTankGroupLegacyHistoryHandler, isLegacyRoomId } from "./tank-group-legacy-history.mjs";
import { createStockLossService } from "./stock-loss-records.mjs";
import { createOrderCareHandler } from "./order-care.mjs";
import { createOrderFollowupHandler } from "./order-followups.mjs";
import { canSubmitPaymentProof, assertPaymentClaimsUnchanged, paymentEvidenceShipmentSnapshot, paymentClaims, linkablePaymentProofPayments } from "./payment-proof-rules.mjs";
import { paymentCorrectionCapabilities, assertPaymentCorrectionsUnchanged, planPaymentCorrection } from "./payment-correction-rules.mjs";
import { creditSaleOrderOwner } from "./credit-sale-approval-rules.mjs";
import { PAYMENT_EVIDENCE_DIRECTORY, PAYMENT_EVIDENCE_MAX_BYTES, isPaymentEvidencePath, resolveEvidenceForSubmission as resolveShippingRefundEvidence, paymentEvidenceMetadata, paymentEvidencePath, decryptPaymentEvidence } from "./payment-evidence.mjs";
import { usesOrderCashier, cashierMethodAllowedForOrder, orderCashierPaymentMethods, resolveOrderCashierMethod } from "./order-cashier-rules.mjs";
import { orderReceivable, hasShippingSettlement, shippingSettlementSummary, registeredOrderCashSummary, planShippingRefund, validateShippingReceipt, validateOrderRefundAllocation, isShippingRefund } from "./shipping-settlement.mjs";
import {
  ensureApprovalNotifications,
  ensureCreditSaleNotifications,
  ensurePersonnelProfileApprovalNotifications,
  ensureNewCustomerApprovalNotifications,
  markNotificationsRead,
  notificationsForRecipient,
  resolveApprovalNotifications,
  resolveCreditSaleNotifications,
  resolvePersonnelProfileApprovalNotifications,
  resolveNewCustomerApprovalNotifications,
} from "./station-notifications.mjs";
import {
  buildStockChangeSnapshot,
  classifyStockMutationForApproval,
  filterEffectiveStockMutation,
  preserveBatchCreationTimes,
  stockApprovalDetailsForResponse,
  stockApprovalReviewDetails,
  stockChangeAdjustmentSignature,
} from "./stock-approval-rules.mjs";
import {
  canApproveCreditSale,
  creditSaleEligibleApprovers,
  isCreditSaleOrderOwner,
} from "./credit-sale-approval-rules.mjs";
import {
  formatWaterQualityMeasurements,
  normalizeWaterQualityParameters,
  normalizeWaterQualityRecord,
  validateWaterQualityParameters,
  waterQualityParameterIdsForGroup,
} from "./water-quality-rules.mjs";
import { productDeleteDisposition } from "./product-delete-rules.mjs";
import { normalizeLocalDateTime } from "./local-datetime-utils.mjs";
import {
  normalizeDamageReplacementSelection,
  snapshotDamageReplacements,
  appendShipmentDamageEvent,
} from "./shipment-damage-utils.mjs";
import {
  captureOrderSalesAmount, preserveOrderSalesSnapshots, assertOrderSalesMetadataUnchanged,
  applyOrderSalesAmountRevision, ORDER_SALES_METADATA_FIELDS,
  assertRefundMetadataUnchanged, refundMetadataSnapshot, refundMetadataForOrder,
} from "./order-sales-snapshots.mjs";
import { appendOrderItemHistory, assertOrderItemHistoryUnchanged } from "./order-item-history.mjs";
import { ordersForSalesSite, salesForSite } from "./order-site-sales.mjs";
import {
  shipmentFulfillmentCorrectionDetail, applyShipmentFulfillmentCorrection,
  fulfillmentCorrectionBlocksProgress, assertFulfillmentCorrectionAllowsProgress,
  assertFulfillmentCorrectionUnchanged,
} from "./shipment-fulfillment-correction.mjs";
import {
  countsAsCompletionShipment,
  shipmentIsResolvedForCompletion,
} from "./shipment-completion-rules.mjs";
import {
  assertActiveShipmentInventoryAssignment,
  assertShipmentInventoryIdentityUnchanged,
  inventoryProjectionForStock,
  normalizeShipmentInventoryId,
  projectedShippedOutStockIds,
  shipmentPatchRequiresAssignmentValidation,
} from "./shipment-inventory-integrity.mjs";
import {
  buildDashboardSalesMetrics,
  buildDashboardFocusDetail,
  buildDashboardFocusOptions,
  buildDashboardLossSeries,
  buildDashboardSalespersonSeries,
  indexShipmentsByOrder,
  lossStockPriceDetail,
} from "./dashboard-summary-aggregates.mjs";
import { resolveDashboardDateRange } from "./dashboard-date-range.mjs";
import {
  healthyFishInventoryMetrics,
  isFishInventoryItem,
} from "./dashboard-healthy-fish-value.mjs";
import { buildBatchRevenueMetrics } from "./batch-revenue-metrics.mjs";
import { buildBatchStockValuations } from "./batch-stock-valuations.mjs";
import { normalizeStockPricing, stockPricingProtectedIds, syncProductStockPrices, reconcileReleasedStockPricing } from "./stock-pricing.mjs";
import {
  buildPurchaseBatchDetail,
  buildPurchaseBatchFishHistory,
  buildPurchaseBatchOrderDetail,
  parseBatchDetailQuery,
  preserveStockEntrySnapshot,
  PURCHASE_BATCH_DETAIL_SQL,
  PURCHASE_BATCH_ORDER_DETAIL_SQL,
} from "./purchase-batch-details.mjs";
import { publicCareText, publicStockNotes } from "./public-care-text.mjs";
import { PUBLIC_SPECIMEN_HISTORY_SQL, publicSpecimenGroupKeys } from "./public-specimen-groups.mjs";
import { resolveAssistantSiteScope } from "./assistant-site-scope.mjs";
import {
  resolveShippingCarrier,
  validateShippingCarrierSettings,
} from "./shipping-carrier-utils.mjs";
import {
  orderMinimumReturnFloorTotal,
  sickMinimumReturnExemption,
} from "./order-pricing-rules.mjs";
import { normalizeOrderCareMemo } from "./order-care-memo.mjs";
import { isSupportedImageMime, validateImageUploadBuffer } from "./media-upload-rules.mjs";
import { buildPickingSlip, buildPickingPdfEntries, shippingWorkbenchEntry, sanitizePickingSlipForVisibleSites, normalizePackingMedia, assertPackingMediaCount, videoHeaderMatchesMime } from "./shipment-picking.mjs";
import { pendingOrderShipments, pendingPickingPreview, pickingNotesForPreview } from "./order-picking.mjs";
import { createConcurrencyLimiter } from "./concurrency-limiter.mjs";
import { createPublicCosStreamHandler } from "./public-cos-stream.mjs";
import { createPublicPhotoPreviewHandler, isPublicPhotoPreviewKey } from "./public-photo-preview.mjs";
import { resolveCreateRecordId } from "./record-id-rules.mjs";
import {
  resolveUniqueOrderMutationTarget,
  resolveUniqueShipmentMutationTarget,
  workbenchOrderLookup,
} from "./order-shipment-mutation-targets.mjs";
import { assertDailyLogSyncIdentity, planDailyLogSave } from "./daily-log-save-rules.mjs";
import { readDailyTarget, saveDailyCore } from "./daily-log-storage.mjs";
import { createPublicRedis } from "./public-redis.mjs";
import { planMaintenancePublicVisibility } from "./maintenance-public-visibility.mjs";
import { comparableMaintenanceLocation, isSharedWaterAction } from "./maintenance-scope-rules.mjs";
import {
  PUBLIC_MEDIA_TOKEN_TTL_MS,
  isSafePublicMediaMime,
  publicMediaCacheMaxAgeSeconds,
  publicMediaProxyPath,
  verifyPublicMediaUrlToken,
} from "./public-media-token.mjs";
import {
  VIDEO_DERIVATIVE_DIRECTORY,
  VIDEO_DERIVATIVE_KINDS,
  normalizeVideoDerivativeKind,
  publicVideoDerivativeProxyPath,
  verifyPublicVideoDerivativeToken,
  videoDerivativeCacheId,
  videoDerivativeFfmpegArgs,
  videoDerivativeRelativePath,
  videoPlaybackFfmpegArgs,
} from "./video-preview.mjs";
import {
  PUBLIC_CATALOG_MAJOR_CATEGORIES,
  describePublicCatalogPolicyChanges,
  migrateLegacyPublicCatalogVisibilityState,
  normalizePublicCatalogCategoryMajorMap,
  normalizePublicCatalogPolicy,
  parsePublicCatalogStockOptionsInput,
  prunePublicCatalogPolicyReferences,
  selectPublicCatalogStock,
  validatePublicCatalogPolicyWrite,
} from "./public-catalog-policy.mjs";
import { PUBLIC_BATCH_ARRIVALS_SQL, publicCatalogStockWithArrivalDates } from "./public-catalog-arrivals.mjs";
import {
  cosObjectDelivery,
  normalizeSingleByteRange,
  upstreamHeader,
} from "./media-range.mjs";
import {
  planGenericStatePatchReadKeys,
  planStateSliceDependencies,
} from "./state-slice-planner.mjs";
import {
  BioRecordConflictError,
  assertUniqueBioRecordIds,
  bioRecordRequiredActions,
  canAccessBioStockSite,
  findUniqueBioStockItem,
  maintenanceRequiredPermissions,
  planBioRecordSave,
} from "./bio-record-rules.mjs";
import { appendBioRecordsMutationSql } from "./bio-record-save-sql.mjs";
import { soldFishConditionNotifications } from "./sold-fish-condition-notifications.mjs";
import {
  STOCK_STATUS_HISTORY_SQL,
  appendStockStatusHistorySql,
  orderReleasedStockChanges,
  stockStatusChanges,
  stockStatusHistoryForResponse,
  stockStatusHistoryPageQuery,
} from "./stock-status-history.mjs";
import {
  assertMaintenanceExpectedItems,
  findMaintenanceMutationLog,
  normalizeMaintenanceClientMutationId,
  prepareMaintenanceMutation,
  resolveMaintenanceDeltaByIds,
  withMaintenanceTransaction,
  withMaintenanceMutationMetadata,
} from "./maintenance-save-rules.mjs";
import {
  applyApprovedPersonnelSelfProfile,
  backfillOrderContactPersonnelIds,
  canViewPersonnelOperationLogs,
  hasPersonnelAccount,
  isPersonnelAccountEnabled,
  missingPersonnelRecordFields,
  normalizePersonnelGender,
  normalizePersonnelSensitiveFields,
  redactPersonnelForViewer,
  resolveActivePersonnelReference,
} from "./personnel-rules.mjs";
import {
  authoritativeStatePatchSiteId,
  assertStatePatchEntityScope,
  assertGenericStatePatchKeyAllowed,
  statePatchActionsForKey,
  statePatchEntityDiff,
  statePatchSiteBindingChanged,
  validateStatePatchShapes,
} from "./state-patch-permission-rules.mjs";
import {
  assertStockMutationExpectation,
  authoritativeStockMutationSiteId,
  buildStockMutationExpectation,
  validateStockMutationRelationships,
} from "./stock-mutation-relationships.mjs";
import {
  STOCK_TRANSFER_IN_TRANSIT,
  STOCK_TRANSFER_RECEIVED,
  assertStockIdsNotInTransfer,
  isStockInTransfer,
  stockTransferId,
} from "./stock-transfer-rules.mjs";
import { planStockTransferDispatch, applyStockTransferDispatch, restoreCancelledTransferDispatch } from "./stock-transfer-dispatch.mjs";
import { shipmentCancellationReview, applyShipmentCancellationReturns } from "./shipment-cancellation.mjs";
import { recentStockTransferItems } from "./stock-transfer-history.mjs";
import {
  TRANSFER_SLIP_SCHEMA, transferIssueScope, newTransferSlipNo, issueSnapshot, insertTransferSlip, recordTransferOutcomes,
} from "./stock-transfer-slips.mjs";
import {
  createTransferDocumentHandler, isTransferPhotoPath, TRANSFER_PHOTO_DIRECTORY,
} from "./stock-transfer-documents-api.mjs";
import {
  sanitizeBioRecordTransferForVisibleSites,
  sanitizeStockTransferForVisibleSites,
} from "./stock-transfer-response-rules.mjs";
import {
  PERSONNEL_SENSITIVE_FIELDS,
  decryptPersonnelSensitiveFields,
  decryptPersonnelProfileProposalFields,
  encryptedPersonnelSensitiveValueKid,
  encryptPersonnelSensitiveFields,
  encryptPersonnelProfileProposalFields,
  parsePersonnelDataKeyring,
  rewrapPersonnelProfileProposalFields,
  rewrapPersonnelSensitiveFields,
} from "./personnel-sensitive-data.mjs";
import {
  PERSONNEL_PROFILE_ATTACHMENT_FIELDS,
  PERSONNEL_PROFILE_SENSITIVE_VALUE_FIELDS,
  PERSONNEL_SELF_PROFILE_FIELDS,
  assertPersonnelSelfProfileComplete,
  attachmentKindForPersonnelProfileField,
  changedPersonnelSelfProfileFields,
  isPersonnelProfileComplete,
  missingPersonnelProfileFields,
  normalizePersonnelSelfProfile,
  personnelProfileChangeDetails,
  personnelSelfProfileSnapshot,
  sanitizePersonnelAttachmentMetadata,
} from "./personnel-profile-rules.mjs";
import {
  PERSONNEL_PRIVATE_ATTACHMENT_DIRECTORY,
  assertPersonnelAttachmentReferenceAccess,
  decryptPersonnelAttachmentBuffer,
  encryptPersonnelAttachmentBuffer,
  isPersonnelPrivateAttachmentPath,
  normalizePersonnelAttachmentKind,
  personnelAttachmentCiphertextKid,
  privatePersonnelAttachmentPath,
  rewrapPersonnelAttachmentBuffer,
  sanitizeAttachmentFilename,
} from "./personnel-private-attachments.mjs";

const execFileAsync = promisify(execFile);
const scryptAsync = promisify(scrypt);
const loginLimiter = createConcurrencyLimiter({ concurrency: 2, maxPending: 24, queueFullMessage: "登录请求较多，请稍后重试" });
const maxJsonBytes = 96 * 1024 * 1024;
const cloudTestEnabled = validateCloudTestEnvironment(process.env);
const resolveCloudTestMedia = createCloudTestMediaResolver({ path: process.env.FISHROOM_CLOUD_TEST_MEDIA_MAP || "/run/cloud-test-media/media-map.json" });

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const dataDir = join(root, ".data");
const legacyStateFile = join(dataDir, "fishroom-state.json");
const distDir = join(root, "dist");
const uploadDir = process.env.UPLOAD_DIR || join(root, "uploads");
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || process.env.LOCAL_API_PORT || 8787);
const releaseRevision = String(process.env.RELEASE_REVISION || "development").trim();
const releaseBuiltAt = String(process.env.RELEASE_BUILT_AT || "").trim();
const stateId = "main";
const MAX_OPERATION_LOGS = 10000;
const STOCK_DUPLICATE_CONFIRMATION_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_FINANCE_DAYS = 30;
const MAX_IMAGE_UPLOAD_BYTES = numberFromEnv(process.env.MAX_IMAGE_UPLOAD_BYTES, 50 * 1024 * 1024);
const MAX_PERSONNEL_ATTACHMENT_BYTES = numberFromEnv(process.env.MAX_PERSONNEL_ATTACHMENT_BYTES, 15 * 1024 * 1024);
const PERSONNEL_ATTACHMENT_DRAFT_RETENTION_MS = numberFromEnv(
  process.env.PERSONNEL_ATTACHMENT_DRAFT_RETENTION_MS,
  30 * 24 * 60 * 60 * 1000
);
const PERSONNEL_ATTACHMENT_REJECTED_RETENTION_MS = numberFromEnv(
  process.env.PERSONNEL_ATTACHMENT_REJECTED_RETENTION_MS,
  30 * 24 * 60 * 60 * 1000
);
const MAX_VIDEO_UPLOAD_BYTES = numberFromEnv(process.env.MAX_VIDEO_UPLOAD_BYTES, 300 * 1024 * 1024);
const VIDEO_TRANSCODE_TIMEOUT_MS = numberFromEnv(process.env.VIDEO_TRANSCODE_TIMEOUT_MS, 5 * 60 * 1000);
const TRANSCODE_VIDEO_UPLOADS = process.env.TRANSCODE_VIDEO_UPLOADS !== "false";
const FFMPEG_PATH = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE_PATH = process.env.FFPROBE_PATH || "ffprobe";
const VIDEO_TRANSCODE_CONCURRENCY = Math.max(1, Math.floor(numberFromEnv(process.env.VIDEO_TRANSCODE_CONCURRENCY, 1)));
const VIDEO_TRANSCODE_MAX_PENDING = Math.max(0, Math.floor(numberFromEnv(process.env.VIDEO_TRANSCODE_MAX_PENDING, 2)));
const VIDEO_TRANSCODE_THREADS = Math.max(1, Math.floor(numberFromEnv(process.env.VIDEO_TRANSCODE_THREADS, 1)));
const VIDEO_TRANSCODE_MAX_EDGE = Math.max(720, Math.floor(numberFromEnv(process.env.VIDEO_TRANSCODE_MAX_EDGE, 1920)));
const VIDEO_TRANSCODE_PRESET = normalizeVideoTranscodePreset(process.env.VIDEO_TRANSCODE_PRESET);
const VIDEO_UPLOAD_CONCURRENCY = Math.max(1, Math.floor(numberFromEnv(process.env.VIDEO_UPLOAD_CONCURRENCY, 3)));
const VIDEO_UPLOAD_MAX_PENDING = Math.max(0, Math.floor(numberFromEnv(process.env.VIDEO_UPLOAD_MAX_PENDING, 6)));
const VIDEO_PREVIEW_CONCURRENCY = Math.max(1, Math.min(2, Math.floor(numberFromEnv(process.env.VIDEO_PREVIEW_CONCURRENCY, 1))));
const VIDEO_PREVIEW_MAX_PENDING = Math.max(0, Math.min(12, Math.floor(numberFromEnv(process.env.VIDEO_PREVIEW_MAX_PENDING, 4))));
const VIDEO_PREVIEW_TIMEOUT_MS = Math.min(
  3 * 60 * 1000,
  Math.max(30_000, Math.floor(numberFromEnv(process.env.VIDEO_PREVIEW_TIMEOUT_MS, 2 * 60 * 1000)))
);
const VIDEO_PREVIEW_DURATION_SECONDS = Math.min(4, Math.max(3, Math.floor(numberFromEnv(process.env.VIDEO_PREVIEW_DURATION_SECONDS, 4))));
const VIDEO_PREVIEW_MAX_EDGE = Math.min(480, Math.max(360, Math.floor(numberFromEnv(process.env.VIDEO_PREVIEW_MAX_EDGE, 480))));
const VIDEO_PREVIEW_FPS = Math.min(15, Math.max(12, Math.floor(numberFromEnv(process.env.VIDEO_PREVIEW_FPS, 12))));
const VIDEO_PREVIEW_BITRATE_KBPS = Math.min(600, Math.max(300, Math.floor(numberFromEnv(process.env.VIDEO_PREVIEW_BITRATE_KBPS, 450))));
const MAX_VIDEO_PREVIEW_BYTES = 2 * 1024 * 1024;
const MAX_VIDEO_POSTER_BYTES = 1024 * 1024;
const VIDEO_PLAYBACK_TIMEOUT_MS = Math.min(
  15 * 60 * 1000,
  Math.max(30_000, Math.floor(numberFromEnv(process.env.VIDEO_PLAYBACK_TIMEOUT_MS, 5 * 60 * 1000)))
);
const VIDEO_DERIVATIVE_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
const MAX_VIDEO_DERIVATIVE_FAILURES = 2_000;
const COS_REQUEST_TIMEOUT_MS = Math.min(
  120_000,
  Math.max(5_000, Math.floor(numberFromEnv(process.env.COS_REQUEST_TIMEOUT_MS, 30_000)))
);
const COS_UPLOAD_TIMEOUT_MS = Math.min(
  15 * 60 * 1000,
  Math.max(30_000, Math.floor(numberFromEnv(process.env.COS_UPLOAD_TIMEOUT_MS, 5 * 60 * 1000)))
);
const videoTranscodeLimiter = createConcurrencyLimiter({
  concurrency: VIDEO_TRANSCODE_CONCURRENCY,
  maxPending: VIDEO_TRANSCODE_MAX_PENDING,
  queueFullMessage: "已有多个视频正在处理，请稍后重试",
});
const videoUploadLimiter = createConcurrencyLimiter({
  concurrency: VIDEO_UPLOAD_CONCURRENCY,
  maxPending: VIDEO_UPLOAD_MAX_PENDING,
  queueFullMessage: "视频上传任务较多，请稍后重试",
});
const videoPreviewLimiter = createConcurrencyLimiter({
  concurrency: VIDEO_PREVIEW_CONCURRENCY,
  maxPending: VIDEO_PREVIEW_MAX_PENDING,
  queueFullMessage: "视频预览生成任务较多，请稍后重试",
});
const publicProjectionLimiter = createConcurrencyLimiter({
  concurrency: 2,
  maxPending: 16,
  queueFullMessage: "公开鱼单查询繁忙，请稍后重试",
});
// Clients can request this one card size, never arbitrary COS transformations.
const servePublicPhotoPreview = createPublicPhotoPreviewHandler({
  getSignedUrl: key => signedCosObjectUrl(key, {
    method: "GET", expires: 600,
    queryString: "imageMogr2/auto-orient/thumbnail/720x720>/quality/75/format/jpg/ignore-error/1",
  }),
});
const streamPublicCosObject = createPublicCosStreamHandler({
  getSignedUrl: (key, { method }) => signedCosObjectUrl(key, { method, expires: 600 }),
  resolveContentType: safePublicMediaContentType,
  inferContentType: (key) => mimeForExtension(extname(key)),
  headerTimeoutMs: COS_REQUEST_TIMEOUT_MS,
  onFailure: ({ key, ...info }) => console.warn("[public-media-failure]", JSON.stringify({
    ...info,
    mediaId: createHash("sha256").update(key).digest("hex").slice(0, 16),
  })),
});
// Never reissue an L2 entry with a fresh L1 lifetime. Its media URLs were
// signed when the public projection was first built.
const PUBLIC_PROJECTION_CACHE_TTL_MS = Math.min(5 * 60 * 1000, PUBLIC_MEDIA_TOKEN_TTL_MS / 2);
const PUBLIC_REDIS_CHECK_MS = 30_000;
const PUBLIC_BIO_CACHE_MAX_ENTRIES = 2_000;
const publicCatalogCache = new Map();
const publicBioRecordsCache = new Map();
const joinCatalog = joinInFlight(), joinTimeline = joinInFlight();
const catalogTags = new WeakMap();
const videoDerivativeJobs = new Map();
const videoDerivativeFailures = new Map();
const videoPlaybackJobs = new Map();
const videoPlaybackFailures = new Map();
const DEFAULT_SITE_ID = "nanjing";
const ALL_SITE_ID = "all";
const DEFAULT_SITES = [
  { id: "jiangyin", name: "江阴" },
  { id: "nanjing", name: "南京" },
  { id: "beijing", name: "北京" },
];
const AUTH_SESSION_TTL_MS = numberFromEnv(process.env.AUTH_SESSION_TTL_MS, 4 * 60 * 60 * 1000);
const AUTH_COOKIE_NAME = "fishroom_auth";
const configuredAuthTokenSecret = process.env.AUTH_SESSION_SECRET || process.env.SESSION_SECRET || "";
if (process.env.NODE_ENV === "production" && !configuredAuthTokenSecret) {
  throw new Error("AUTH_SESSION_SECRET or SESSION_SECRET must be set in production");
}
const authTokenSecret = configuredAuthTokenSecret || randomBytes(32).toString("hex");
const publicRedis = createPublicRedis({ secret: authTokenSecret, stateId });
const configuredPersonnelDataKeyring = process.env.PERSONNEL_DATA_KEYRING_JSON || "";
if (process.env.NODE_ENV === "production" && !configuredPersonnelDataKeyring) {
  throw new Error("PERSONNEL_DATA_KEYRING_JSON must be set in production");
}
const personnelDataKeyring = parsePersonnelDataKeyring(configuredPersonnelDataKeyring);
const newCustomerEvidenceLimiter = createConcurrencyLimiter({ concurrency: 1, maxPending: 2, queueFullMessage: "凭证图片处理繁忙，请稍后重试" });

const NEW_CUSTOMER_EVIDENCE_SELECT = `SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
  data -> 'orders' AS orders, data -> 'customers' AS customers,
  data -> 'newCustomerEvidenceAttachments' AS "newCustomerEvidenceAttachments" FROM app_state WHERE id = $1`;

async function readNewCustomerEvidence(record) {
  const path = newCustomerEvidencePath(uploadDir, record.id);
  let handle;
  try {
    // Refuse symlinks; only our immutable files are admissible.
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile() || info.size > NEW_CUSTOMER_EVIDENCE_MAX_BYTES * 2) throw new Error("Invalid evidence file");
    return decryptNewCustomerEvidence(await handle.readFile(), record, personnelDataKeyring);
  } catch (error) {
    if (error.statusCode) throw error;
    throw Object.assign(new Error("凭证文件暂不可用，请联系管理员"), { statusCode: 409, code: "NEW_CUSTOMER_EVIDENCE_FILE_UNAVAILABLE" });
  } finally { await handle?.close(); }
}

// Only unsubmitted drafts expire. Bound evidence survives approvals/rejections forever.
async function cleanupNewCustomerEvidenceDrafts() {
  const client = await pool.connect();
  const removed = [];
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(`SELECT data -> 'newCustomerEvidenceAttachments' AS "newCustomerEvidenceAttachments" FROM app_state WHERE id = $1 FOR UPDATE`, [stateId]);
    const records = Array.isArray(rows[0]?.newCustomerEvidenceAttachments) ? rows[0].newCustomerEvidenceAttachments : [];
    const expired = records.filter((record) => isNewCustomerEvidenceId(record?.id) && evidenceIsExpired(record));
    const retained = records.filter((record) => !expired.includes(record));
    if (expired.length) await client.query("UPDATE app_state SET data = jsonb_set(data, '{newCustomerEvidenceAttachments}', $2::jsonb, true), updated_at = now() WHERE id = $1", [stateId, JSON.stringify(retained)]);
    // The writer also takes this row lock before creating files. Reconcile crash orphans
    // only after the full TTL, and only generated .bin names in our dedicated directory.
    const known = new Set(retained.map((record) => record?.id));
    const files = await readdir(join(uploadDir, NEW_CUSTOMER_EVIDENCE_DIRECTORY), { withFileTypes: true }).catch((error) => { if (error.code === "ENOENT") return []; throw error; });
    for (const file of files) {
      const id = file.name.endsWith(".bin") ? file.name.slice(0, -4) : "";
      if (!file.isFile() || !isNewCustomerEvidenceId(id) || known.has(id)) continue;
      const path = newCustomerEvidencePath(uploadDir, id);
      const info = await stat(path);
      if (expired.some((record) => record.id === id) || info.mtimeMs + NEW_CUSTOMER_EVIDENCE_DRAFT_TTL < Date.now()) removed.push(path);
    }
    await client.query("COMMIT");
    for (const path of removed) await rm(path, { force: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.warn("[new-customer-evidence] draft cleanup failed", error.code || "unknown");
  } finally { client.release(); }
}
const allowDefaultCredentials = process.env.ALLOW_DEFAULT_CREDENTIALS === "true";
const BOOTSTRAP_AUTH_ACCOUNTS = [
  { id: "person-admin", name: "admin", username: "admin", password: process.env.BOOTSTRAP_ADMIN_PASSWORD || "", accessRole: "admin", employmentStatus: "active" },
  { id: "person-staff", name: "staff", username: "staff", password: process.env.BOOTSTRAP_STAFF_PASSWORD || "", accessRole: "staff", employmentStatus: "active" },
  { id: "person-staff-a", name: "员工A", username: "staff-a", password: process.env.BOOTSTRAP_STAFF_A_PASSWORD || "", accessRole: "staff", employmentStatus: "active" },
].filter((account) => account.password);
const DEFAULT_CREDENTIAL_DIGESTS = new Set([
  "8da193366e1554c08b2870c50f737b9587c3372b656151c4a96028af26f51334",
  "6a49d425846a4d91e07e1ed9ea784e28a9a51381f53189bae64cbd53491e37b4",
  "58624d00f23ec46db114b446abf858d4310b88a970c69782ff3d3723b1fa2eec",
  "f5aeab35700ff0aa77236eb296bd9e4e7b9b55cda1b790718f14d712184d8909",
]);
const PERMISSION_MODULE_KEYS = [
  "species",
  "products",
  "tankGroups",
  "batches",
  "stockIn",
  "daily",
  "lossRecords",
  "customers",
  "orders",
  "finance",
  "accounts",
];
const PERMISSION_ACTIONS = ["create", "update", "delete"];
const STATE_PATCH_PERMISSION_MODULES = {
  systemSettings: "accounts",
  sites: "accounts",
  species: "species",
  speciesCategories: "accounts",
  speciesCategoryMajorMap: "accounts",
  publicCatalogPolicy: "accounts",
  products: "products",
  productOrigins: "products",
  tankGroups: "tankGroups",
  batches: "batches",
  stock: "stockIn",
  logs: "daily",
  waterQualityRecords: "daily",
  checks: "daily",
  bioRecords: "daily",
  lossRecords: "lossRecords",
  customers: "customers",
  customerSources: "customers",
  orders: "orders",
  shipments: "orders",
};
const STATE_PATCH_MODULE_LABELS = {
  systemSettings: "系统设置",
  sites: "场地管理",
  species: "物种管理",
  speciesCategories: "分类管理",
  speciesCategoryMajorMap: "分类管理",
  publicCatalogPolicy: "鱼单管理",
  products: "商品管理",
  productOrigins: "商品产地",
  tankGroups: "缸组管理",
  batches: "采购批次",
  stock: "库存明细",
  logs: "日常管理",
  waterQualityRecords: "水质记录",
  checks: "盘库管理",
  bioRecords: "生物记录",
  lossRecords: "损耗记录",
  customers: "客户管理",
  customerSources: "客户来源",
  orders: "订单管理",
  shipments: "发货管理",
};
const ADMIN_ONLY_STATE_PATCH_KEYS = new Set([
  "systemSettings",
  "sites",
  "speciesCategories",
  "speciesCategoryMajorMap",
  "publicCatalogPolicy",
]);
const PASSWORD_HASH_PREFIX = "scrypt$1$";
const cosConfig = {
  secretId: process.env.COS_SECRET_ID || "",
  secretKey: process.env.COS_SECRET_KEY || "",
  bucket: process.env.COS_BUCKET || "",
  region: process.env.COS_REGION || "",
  publicBaseUrl: String(process.env.COS_PUBLIC_BASE_URL || "").replace(/\/+$/, ""),
  prefix: String(process.env.COS_PREFIX || "fishroom").replace(/^\/+|\/+$/g, ""),
};
let cosDownloadClient;
let cosUploadClient;

const aiConfig = {
  apiKey: process.env.AI_API_KEY || process.env.OPENAI_API_KEY || "",
  apiBaseUrl: String(process.env.AI_API_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
  chatPath: `/${String(process.env.AI_CHAT_COMPLETIONS_PATH || "chat/completions").replace(/^\/+/, "")}`,
  model: process.env.AI_MODEL || process.env.OPENAI_MODEL || "gpt-4o-mini",
  temperature: numberFromEnv(process.env.AI_TEMPERATURE, 0.2),
  timeoutMs: numberFromEnv(process.env.AI_TIMEOUT_MS, 25000),
  maxContextRows: numberFromEnv(process.env.AI_MAX_CONTEXT_ROWS, 80),
};

const feishuConfig = {
  webhookUrl: process.env.FEISHU_WEBHOOK_URL || "",
  webhookSecret: process.env.FEISHU_WEBHOOK_SECRET || "",
  appId: process.env.FEISHU_APP_ID || "",
  appSecret: process.env.FEISHU_APP_SECRET || "",
  verificationToken: process.env.FEISHU_VERIFICATION_TOKEN || "",
  openApiBaseUrl: String(process.env.FEISHU_OPEN_API_BASE_URL || "https://open.feishu.cn").replace(/\/+$/, ""),
  defaultSiteId: process.env.FEISHU_DEFAULT_SITE_ID || ALL_SITE_ID,
};
let feishuTenantTokenCache = { token: "", expiresAt: 0 };
const weatherForecastConfig = {
  geocodingBaseUrl: String(process.env.WEATHER_GEOCODING_BASE_URL || "https://geocoding-api.open-meteo.com/v1/search").replace(/\/+$/, ""),
  forecastBaseUrl: String(process.env.WEATHER_FORECAST_BASE_URL || "https://api.open-meteo.com/v1/forecast").replace(/\/+$/, ""),
  timeoutMs: numberFromEnv(process.env.WEATHER_FORECAST_TIMEOUT_MS, 8000),
  cacheTtlMs: numberFromEnv(process.env.WEATHER_FORECAST_CACHE_TTL_MS, 6 * 60 * 60 * 1000),
};
const weatherForecastCache = new Map();
const STATE_KEYS = [
  "systemSettings",
  "sites",
  "personnel",
  "operationLogs",
  "species",
  "speciesCategories",
  "speciesCategoryMajorMap",
  "publicCatalogPolicy",
  "products",
  "productOrigins",
  "tankGroups",
  "batches",
  "stock",
  "lossRecords",
  "logs",
  "waterQualityRecords",
  "checks",
  "bioRecords",
  "orders",
  "shipments",
  "customers",
  "customerSources",
];
const STATE_KEY_SET = new Set(STATE_KEYS);
const pgConfig = {
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || process.env.POSTGRES_DB || "fishroom",
  user: process.env.PGUSER || process.env.POSTGRES_USER || "fishroom",
  password: process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD || "fishroom_local_password",
};

const { Pool } = pg;
const pool = new Pool({
  ...(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : pgConfig),
  onConnect: configureStateConnection,
  connectionTimeoutMillis: Math.max(1000, numberFromEnv(process.env.FISHROOM_POOL_WAIT_MS, 15000)),
});
// Idle clients are removed by pg. A transient disconnect must not kill the
// process or put database details into the response or the container log.
pool.on("error", error => console.error("[db-pool]", diagnosticCode(error)));
const ensureSchema = initializeOnce(initializeSchema);
const miniProgramAppId = process.env.WECHAT_MINIPROGRAM_APP_ID || "";
const miniIdentitySecret = process.env.WECHAT_MINIPROGRAM_IDENTITY_SECRET || configuredAuthTokenSecret;
const miniMemberships = createMiniMemberships({ pool, stateId, appId: miniProgramAppId, calculateOrderPoints });
const pointsShop = createPointsShop({
  pool, stateId, appId: miniProgramAppId, sendJson, visibleSiteIdsForAccount,
  ensure: () => miniMemberships.ensureSchema(miniProgramAuth.ensureSchema),
  readPoints: miniMemberships.readPoints, readJson: (req, limit) => readMembershipBody(req, readBody, limit),
  refreshAuth: refreshLockedMutationAuth, hasPermission: hasModulePermission,
});
const galleryFixture = process.env.NODE_ENV === "test" && !cloudTestEnabled;
const galleryMirror = cloudTestEnabled ? "/run/cloud-test-media/fish-atlas" :
  (galleryFixture && process.env.FISHROOM_GALLERY_TEST_MIRROR) || "/run/fishroom-gallery";
const handleFishGallery = createFishGallery({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedMutationAuth, hasPermission: hasModulePermission,
  media: { ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH }, mirror: galleryMirror,
  vision: galleryFixture ? localVision(FFMPEG_PATH,process.env.FISHROOM_GALLERY_TEST_RUNTIME) : undefined,
  origins: origin => cloudTestEnabled ? origin === "https://test.marineforest.com.cn" :
    process.env.NODE_ENV === "production" ? ["https://marineforest.com.cn","https://www.marineforest.com.cn"].includes(origin) :
    /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin),
});
const triageTrial = createTriageTrial({
  atlas: createFishAtlas({
    pool, stateId, media: { ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH },
    mirror: cloudTestEnabled ? "/run/cloud-test-media/fish-atlas" : undefined,
    signed: async url => {
      const key = cosKeyFromUrl(url);
      return key ? signedCosObjectUrl(key, { expires: 120 }) : "";
    },
  }),
  production: process.env.NODE_ENV === "production" && process.env.FISHROOM_ADMIN_TRIAGE === "production",
  cloudTest: cloudTestEnabled, readBody, sendJson, revalidate: authenticateApiRequest, sessionToken: bearerTokenFromRequest,
  testSocket: process.env.NODE_ENV === "test" ? process.env.FISHROOM_TRIAGE_TEST_SOCKET : undefined,
  media: { ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH },
});
const fishAnalysis = createFishAnalysis({
  trialAllowed: triageTrial.allowed,
  pool, appId: miniProgramAppId, keyring: personnelDataKeyring, isolated: process.env.FISHROOM_CLOUD_TEST === "true",
  accounts: pointsShop.accounts, sendJson, refreshAuth: refreshLockedMutationAuth,
  ensure: () => miniMemberships.ensureSchema(miniProgramAuth.ensureSchema),
  readJson: (req, limit) => readMembershipBody(req, readBody, limit),
  media: { ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH },
});
const miniProgramAuth = createMiniProgramAuth({
  fishAnalysis,
  pool,
  appId: miniProgramAppId,
  appSecret: process.env.WECHAT_MINIPROGRAM_APP_SECRET || "",
  identitySecret: miniIdentitySecret,
  serviceContact: async current => {
    await ensureSchema();
    return miniServiceContact(pool, stateId, miniProgramAppId, current);
  },
  profile: createMiniProfile({ pool, stateId, appId: miniProgramAppId, identitySecret: miniIdentitySecret, persist: persistMiniProfile }),
  readBody,
  membership: miniMemberships,
  pointsShop: pointsShop.customer,
  pointActivity: pointsShop.activity,
  readMembershipBody,
});

const handleTrial = createTrial({
  secret: authTokenSecret, tokenFor: bearerTokenFromRequest, readBody,
  revalidate: authenticateApiRequest, cloudTest: cloudTestEnabled,
  restoreCookie(req) {
    const token = bearerTokenFromRequest(req);
    const payload = verifyAuthToken(token);
    if (!payload || token.split(".").length !== 2) return null;
    return authCookieHeader(token, payload.exp);
  },
  socketPath: process.env.NODE_ENV === "test" ? process.env.FISHROOM_TRIAL_TEST_SOCKET : undefined,
  async snapshot(req, priorVersion) {
    if (priorVersion) {
      const { rows: [head] } = await pool.query("SELECT revision::text AS version FROM app_state WHERE id = $1", [stateId]);
      if (head?.version === priorVersion) return { version: priorVersion };
    }
    const plan = planStateSliceDependencies(["customers", "orders", "products", "shipments", "species"]);
    const fields = [...new Set(["personnel", ...plan.queryKeys])];
    const { rows: [row] } = await pool.query(
      `SELECT revision::text AS version, fields.* ${stateProjection(fields)}`, [stateId]);
    refreshLockedMutationAuth(req, row);
    const projected = Object.fromEntries(plan.queryKeys.map(key => [key, row[key] ?? null]));
    const data = pickState(sanitizeStateForResponse(projected, req), plan.requestedKeys, { liteSpecies: true });
    return { version: row.version, data };
  },
});
const negotiateSlice = createSliceManifests();
const jsonHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Fishroom-Order-Base, X-Fishroom-Order-Reply, X-Fishroom-Slice, X-Fishroom-Catalog, X-Fishroom-Membership",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function jsonEncoding(req, bytes) {
  if (bytes <= 1024 || req.headers.range) return null;
  let br = 0, gzip = 0;
  for (const entry of String(req.headers["accept-encoding"] || "").toLowerCase().split(",")) {
    const match = /^\s*(br|gzip)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(entry);
    if (match?.[1] === "gzip") gzip = Number(match[2] ?? 1);
    if (match?.[1] === "br") br = Number(match[2] ?? 1);
  }
  if (br > 0 && br >= gzip && bytes >= 65536 && req.url?.split("?", 1)[0] === "/api/state/slice") return "br";
  return gzip > 0 ? "gzip" : null;
}

function authorizedJsonReplacer(req) {
  // A cross-site order may retain an immutable physical-location snapshot.
  // Apply the same site redaction to every response path, including bootstrap,
  // mutation echoes and historical audits, without changing stored evidence.
  const siteIds = normalizeVisibleSiteIds(req?.auth?.account?.visibleSiteIds);
  const redact = req?.auth?.account && req.auth.account.accessRole !== "admin";
  return redact ? (key, value) => key === "pickingSlip" ? sanitizePickingSlipForVisibleSites(value, siteIds) : value : undefined;
}

function sendJson(req, res, status, body, extraHeaders = {}) {
  sendJsonPayload(req, res, status, () => JSON.stringify(body, authorizedJsonReplacer(req)), extraHeaders);
}

function sendJsonPayload(req, res, status, serialize, extraHeaders = {}) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  if (req?._bodyLimitExceeded) {
    status = 413;
    serialize = () => JSON.stringify({ ok: false, error: "提交的数据过大，请分批提交" });
  }
  if (!res.hasHeader?.("Cache-Control")) res.setHeader?.("Cache-Control", "no-store, private");
  const payload = Buffer.from(serialize());
  res._logicalResponseBytes = payload.length;
  const startedAt = req?._requestStartedAt;
  const elapsedMs = typeof startedAt === "bigint"
    ? Number(process.hrtime.bigint() - startedAt) / 1_000_000
    : 0;
  const timingHeaders = elapsedMs > 0 ? {
    "Server-Timing": `app;dur=${elapsedMs.toFixed(1)}`,
    "X-Response-Bytes": String(payload.length),
  } : {};
  const encoding = jsonEncoding(req, payload.length);
  if (encoding) {
    res.writeHead(status, {
      ...jsonHeaders,
      ...timingHeaders,
      ...extraHeaders,
      "Content-Encoding": encoding,
      "Vary": "Accept-Encoding",
    });
    const stream = encoding === "br"
      ? createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 2 } })
      : createGzip();
    void pipeline(stream, res).catch(() => { if (!res.destroyed) res.destroy(); });
    stream.end(payload);
    return;
  }

  res.writeHead(status, { ...jsonHeaders, ...timingHeaders, ...extraHeaders });
  res.end(payload);
}

function uid(prefix = "log") {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function mergeProductOrigins(origins = [], products = []) {
  const merged = [];
  const add = (value) => {
    const origin = String(value ?? "").trim();
    if (origin && !merged.includes(origin)) merged.push(origin);
  };
  if (Array.isArray(origins)) origins.forEach(add);
  if (Array.isArray(products)) products.forEach((product) => add(product?.origin));
  return merged;
}

function normalizeSiteId(value) {
  const id = String(value ?? "").trim();
  return id || DEFAULT_SITE_ID;
}

function normalizeSiteScope(value) {
  const id = String(value ?? "").trim();
  return id === ALL_SITE_ID ? ALL_SITE_ID : normalizeSiteId(id);
}

function matchesSite(item, siteId) {
  if (siteId === ALL_SITE_ID) return true;
  return normalizeSiteId(item?.siteId) === siteId;
}

function normalizeVisibleSiteIds(value, sites = []) {
  if (!Array.isArray(value)) return [];
  const allowedIds = new Set((Array.isArray(sites) ? sites : []).map((site) => normalizeSiteId(site?.id)));
  const normalized = [];
  value.forEach((item) => {
    const rawId = String(item ?? "").trim();
    const id = rawId ? normalizeSiteId(rawId) : "";
    if (!id || (allowedIds.size > 0 && !allowedIds.has(id)) || normalized.includes(id)) return;
    normalized.push(id);
  });
  return normalized;
}

function visibleSiteIdsForAccount(account = {}, state = {}) {
  const sites = getSitesFromState(state);
  const allSiteIds = sites.map((site) => site.id);
  if (account?.accessRole === "admin") return allSiteIds;
  const configuredIds = normalizeVisibleSiteIds(account?.visibleSiteIds, sites);
  return configuredIds;
}

function requireVisibleSiteForAuth(req, state = {}, siteId, message = "不能访问未授权场地的数据") {
  const normalized = String(siteId ?? "").trim();
  const siteMatches = (Array.isArray(state?.sites) ? state.sites : []).filter((site) =>
    String(site?.id ?? "").trim() === normalized
  );
  if (normalized && siteMatches.length === 1 &&
      visibleSiteIdsForAccount(req?.auth?.account, state).includes(normalized)) return normalized;
  const error = new Error(message);
  error.statusCode = 403;
  error.code = "SITE_FORBIDDEN";
  throw error;
}

// These helpers must only be called after the app_state row has been locked.
// They fail closed on duplicate IDs before applying the authoritative order
// site scope, so a visible duplicate can never authorize a hidden record.
function resolveAuthorizedLockedOrderTarget(req, state = {}, orderId) {
  const target = resolveUniqueOrderMutationTarget(state, orderId);
  requireVisibleSiteForAuth(req, state, target.siteId, "不能操作未授权场地的订单");
  return target;
}

function resolveAuthorizedLockedShipmentTarget(req, state = {}, shipmentId) {
  const target = resolveUniqueShipmentMutationTarget(state, shipmentId);
  requireVisibleSiteForAuth(req, state, target.siteId, "不能操作未授权场地的发货单");
  return target;
}

function matchesAnyVisibleSite(item, visibleSiteIds = []) {
  return visibleSiteIds.some((siteId) => matchesSite(item, siteId));
}

function stockMatchesSite(state = {}, item = {}, siteId = ALL_SITE_ID) {
  if (siteId === ALL_SITE_ID) return true;
  const tankSiteId = findSubTank(state, item?.subTankId)?.group?.siteId;
  if (tankSiteId) return normalizeSiteId(tankSiteId) === siteId;
  return matchesSite(item, siteId);
}

function stockMatchesAnyVisibleSite(state = {}, item = {}, visibleSiteIds = []) {
  return visibleSiteIds.some((siteId) => stockMatchesSite(state, item, siteId));
}

const trustedInventoryProjectionStates = new WeakSet();

function stateWithInventoryProjection(state = {}, stock = state?.stock, overrides = {}) {
  const next = {
    ...state,
    ...overrides,
    inventoryProjection: inventoryProjectionForStock(state, stock, {
      inheritProjection: trustedInventoryProjectionStates.has(state),
    }),
  };
  // Full cancellation snapshots are an append-only server audit, never a client state collection.
  delete next.shipmentCancellationAudits;
  delete next.paymentEvidenceAttachments;
  delete next.paymentEvidenceAudits;
  trustedInventoryProjectionStates.add(next);
  return next;
}

function siteFilteredState(state = {}, siteId = ALL_SITE_ID) {
  const scope = normalizeSiteScope(siteId);
  if (scope === ALL_SITE_ID) {
    return stateWithInventoryProjection(state);
  }
  const tankGroups = (Array.isArray(state.tankGroups) ? state.tankGroups : []).filter((item) => matchesSite(item, scope));
  const subTankIds = new Set(tankGroups.flatMap((group) =>
    (Array.isArray(group?.subTanks) ? group.subTanks : []).map((tank) => String(tank?.id ?? "")).filter(Boolean)
  ));
  const orders = (Array.isArray(state.orders) ? state.orders : []).filter((item) => matchesSite(item, scope));
  const orderIds = new Set(orders.map((order) => String(order?.id ?? "")).filter(Boolean));
  const stock = (Array.isArray(state.stock) ? state.stock : []).filter((item) => stockMatchesSite(state, item, scope));
  const stockIds = new Set(stock.map((item) => String(item?.id ?? "")).filter(Boolean));
  return stateWithInventoryProjection(state, stock, {
    tankGroups,
    batches: (Array.isArray(state.batches) ? state.batches : []).filter((item) => matchesSite(item, scope)),
    stock,
    logs: (Array.isArray(state.logs) ? state.logs : []).filter((item) =>
      matchesSite(item, scope) || subTankIds.has(String(item?.subTankId ?? ""))
    ),
    waterQualityRecords: (Array.isArray(state.waterQualityRecords) ? state.waterQualityRecords : []).filter((item) =>
      matchesSite(item, scope) || tankGroups.some((group) => String(group?.id ?? "") === String(item?.tankGroupId ?? ""))
    ),
    checks: (Array.isArray(state.checks) ? state.checks : []).filter((item) =>
      matchesSite(item, scope) || subTankIds.has(String(item?.subTankId ?? ""))
    ),
    lossRecords: (Array.isArray(state.lossRecords) ? state.lossRecords : []).filter((item) =>
      matchesSite(item, scope) || stockIds.has(String(item?.stockItemId ?? ""))
    ),
    bioRecords: (Array.isArray(state.bioRecords) ? state.bioRecords : []).filter((item) =>
      matchesSite(item, scope) || stockIds.has(String(item?.stockItemId ?? ""))
    ),
    orders,
    shipments: (Array.isArray(state.shipments) ? state.shipments : []).filter((item) =>
      matchesSite(item, scope) || orderIds.has(String(item?.orderId ?? ""))
    ),
  });
}

function sendOrderMutation(req, res, state, visible, base, version, payload) {
  const response = orderMutationResponse(req.headers["x-fishroom-order-base"], base, version,
    () => siteVisibilityFilteredState(state, req.auth?.account), visible, payload,
    req.headers["x-fishroom-order-reply"] === "changes-v1");
  sendJson(req, res, 200, response);
}

function siteVisibilityFilteredState(state = {}, account = {}) {
  if (!account || account.accessRole === "admin") {
    return stateWithInventoryProjection(state);
  }
  const visibleSiteIds = visibleSiteIdsForAccount(account, state);
  const tankGroups = (Array.isArray(state.tankGroups) ? state.tankGroups : []).filter((item) =>
    matchesAnyVisibleSite(item, visibleSiteIds)
  );
  const subTankIds = new Set(tankGroups.flatMap((group) =>
    (Array.isArray(group?.subTanks) ? group.subTanks : []).map((tank) => String(tank?.id ?? "")).filter(Boolean)
  ));
  const orders = (Array.isArray(state.orders) ? state.orders : []).filter((item) =>
    matchesAnyVisibleSite(item, visibleSiteIds)
  );
  const orderIds = new Set(orders.map((order) => String(order?.id ?? "")).filter(Boolean));
  // Resolve against all sites (including hidden ones), preserving the first
  // match used by findSubTank even if legacy data contains duplicate IDs.
  const tankSites = new Map();
  for (const group of Array.isArray(state.tankGroups) ? state.tankGroups : []) {
    for (const tank of Array.isArray(group?.subTanks) ? group.subTanks : []) {
      const id = String(tank?.id ?? "").trim();
      if (id && !tankSites.has(id)) tankSites.set(id, group.siteId);
    }
  }
  const stock = (Array.isArray(state.stock) ? state.stock : []).filter(item => {
    const site = tankSites.get(String(item?.subTankId ?? "").trim());
    return site ? visibleSiteIds.includes(normalizeSiteId(site)) : matchesAnyVisibleSite(item, visibleSiteIds);
  });
  const stockIds = new Set(stock.map((item) => String(item?.id ?? "")).filter(Boolean));
  return stateWithInventoryProjection(state, stock, {
    tankGroups,
    batches: (Array.isArray(state.batches) ? state.batches : []).filter((item) =>
      matchesAnyVisibleSite(item, visibleSiteIds)
    ),
    stock: stock.map((item) => sanitizeStockTransferForVisibleSites(item, visibleSiteIds)),
    logs: (Array.isArray(state.logs) ? state.logs : []).filter((item) =>
      matchesAnyVisibleSite(item, visibleSiteIds) || subTankIds.has(String(item?.subTankId ?? ""))
    ),
    waterQualityRecords: (Array.isArray(state.waterQualityRecords) ? state.waterQualityRecords : []).filter((item) =>
      matchesAnyVisibleSite(item, visibleSiteIds) || tankGroups.some((group) => String(group?.id ?? "") === String(item?.tankGroupId ?? ""))
    ),
    checks: (Array.isArray(state.checks) ? state.checks : []).filter((item) =>
      matchesAnyVisibleSite(item, visibleSiteIds) || subTankIds.has(String(item?.subTankId ?? ""))
    ),
    lossRecords: (Array.isArray(state.lossRecords) ? state.lossRecords : []).filter((item) =>
      matchesAnyVisibleSite(item, visibleSiteIds) || stockIds.has(String(item?.stockItemId ?? ""))
    ),
    bioRecords: (Array.isArray(state.bioRecords) ? state.bioRecords : []).filter((item) =>
      matchesAnyVisibleSite(item, visibleSiteIds) || stockIds.has(String(item?.stockItemId ?? ""))
    ).map((record) => sanitizeBioRecordTransferForVisibleSites(record, visibleSiteIds)),
    orders,
    shipments: (Array.isArray(state.shipments) ? state.shipments : []).filter((item) =>
      matchesAnyVisibleSite(item, visibleSiteIds) || orderIds.has(String(item?.orderId ?? ""))
    ),
  });
}

function sanitizeTransferCollectionsForAuth(state = {}, account = {}, {
  stock = [],
  bioRecords = [],
} = {}) {
  const visibleSiteIds = visibleSiteIdsForAccount(account, state);
  const options = { isAdmin: account?.accessRole === "admin" };
  return {
    stock: (Array.isArray(stock) ? stock : [])
      .map((item) => sanitizeStockTransferForVisibleSites(item, visibleSiteIds, options)),
    bioRecords: (Array.isArray(bioRecords) ? bioRecords : [])
      .map((record) => sanitizeBioRecordTransferForVisibleSites(record, visibleSiteIds, options)),
  };
}

function inventoryProjectionForResponse(state = {}, req = {}) {
  return siteVisibilityFilteredState(state, req?.auth?.account).inventoryProjection ?? {
    outStockIds: [],
    outDateByStockId: {},
  };
}

const GENERIC_PATCH_SITE_SCOPED_KEYS = new Set([
  "tankGroups",
  "batches",
  "stock",
  "lossRecords",
  "logs",
  "waterQualityRecords",
  "checks",
  "orders",
  "shipments",
]);

function genericPatchRecordSiteId(state = {}, key = "", record = {}) {
  const directSiteId = String(record?.siteId ?? "").trim();
  if (key === "tankGroups" || key === "batches" || key === "orders") {
    return authoritativeStatePatchSiteId(directSiteId, undefined);
  }
  if (key === "stock") {
    const subTankId = String(record?.subTankId ?? "").trim();
    const relationshipSites = subTankId
      ? (Array.isArray(state.tankGroups) ? state.tankGroups : []).flatMap((group) =>
          (Array.isArray(group?.subTanks) ? group.subTanks : [])
            .filter((tank) => String(tank?.id ?? "") === subTankId)
            .map(() => String(group?.siteId ?? "").trim())
        )
      : [];
    return authoritativeStatePatchSiteId(directSiteId, relationshipSites);
  }
  if (key === "shipments") {
    const orderId = String(record?.orderId ?? "").trim();
    const relationshipSites = orderId
      ? (Array.isArray(state.orders) ? state.orders : [])
          .filter((item) => String(item?.id ?? "") === orderId)
          .map((item) => String(item?.siteId ?? "").trim())
      : [];
    return authoritativeStatePatchSiteId(directSiteId, relationshipSites);
  }
  if (key === "lossRecords") {
    const stockItemId = String(record?.stockItemId ?? "").trim();
    const relationshipSites = stockItemId
      ? (Array.isArray(state.stock) ? state.stock : [])
          .filter((item) => String(item?.id ?? "") === stockItemId)
          .map((item) => genericPatchRecordSiteId(state, "stock", item))
      : [];
    return authoritativeStatePatchSiteId(directSiteId, relationshipSites);
  }
  if (key === "waterQualityRecords") {
    const tankGroupId = String(record?.tankGroupId ?? "").trim();
    const relationshipSites = tankGroupId
      ? (Array.isArray(state.tankGroups) ? state.tankGroups : [])
          .filter((item) => String(item?.id ?? "") === tankGroupId)
          .map((item) => String(item?.siteId ?? "").trim())
      : [];
    return authoritativeStatePatchSiteId(directSiteId, relationshipSites);
  }
  if (key === "logs" || key === "checks") {
    const groups = Array.isArray(state.tankGroups) ? state.tankGroups : [];
    const tankGroupId = String(record?.tankGroupId ?? "").trim();
    const subTankId = String(record?.subTankId ?? "").trim();
    if (key === "checks" && !subTankId) return "";
    const groupMatches = tankGroupId
      ? groups.filter((group) => String(group?.id ?? "") === tankGroupId)
      : [];
    const subTankMatches = subTankId
      ? groups.flatMap((group) =>
          (Array.isArray(group?.subTanks) ? group.subTanks : [])
            .filter((tank) => String(tank?.id ?? "") === subTankId)
            .map(() => group)
        )
      : [];
    let relationshipSites;
    if (tankGroupId && subTankId) {
      relationshipSites = groupMatches.length === 1 && subTankMatches.length === 1 && groupMatches[0] === subTankMatches[0]
        ? [String(groupMatches[0]?.siteId ?? "").trim()]
        : [];
    } else if (tankGroupId) {
      relationshipSites = groupMatches.map((group) => String(group?.siteId ?? "").trim());
    } else if (subTankId) {
      relationshipSites = subTankMatches.map((group) => String(group?.siteId ?? "").trim());
    }
    return authoritativeStatePatchSiteId(directSiteId, relationshipSites);
  }
  return authoritativeStatePatchSiteId(directSiteId, undefined);
}

function validateGenericStatePatchSiteScope(req, current = {}, next = {}, changedKeys = []) {
  const isAdmin = req?.auth?.account?.accessRole === "admin";
  const visibleSiteIds = isAdmin
    ? new Set()
    : new Set(visibleSiteIdsForAccount(req?.auth?.account, current).map(normalizeSiteId));
  for (const key of changedKeys) {
    if (!GENERIC_PATCH_SITE_SCOPED_KEYS.has(key)) continue;
    const diff = statePatchEntityDiff(
      Array.isArray(current[key]) ? current[key] : [],
      Array.isArray(next[key]) ? next[key] : [],
      key,
    );
    const nextById = new Map((Array.isArray(next[key]) ? next[key] : [])
      .map((record) => [String(record?.id ?? ""), record]));
    const recordSiteId = (record) => {
      const sourceState = nextById.get(String(record?.id ?? "")) === record ? next : current;
      return genericPatchRecordSiteId(sourceState, key, record);
    };
    const invalidRelationship =
      diff.created.some((record) => !recordSiteId(record)) ||
      diff.deleted.some((record) => !recordSiteId(record)) ||
      diff.updated.some(({ before, after }) => !recordSiteId(before) || !recordSiteId(after));
    if (invalidRelationship) {
      const error = new Error("场地记录的关联对象不存在、不唯一或与记录场地不一致");
      error.statusCode = 400;
      error.code = "STATE_PATCH_SITE_RELATION_INVALID";
      throw error;
    }
    if (diff.updated.some(({ before, after }) => statePatchSiteBindingChanged(key, before, after))) {
      const error = new Error("场地、缸位及关联对象不能通过通用状态补丁变更，请使用对应专用功能");
      error.statusCode = 400;
      error.code = "STATE_PATCH_SITE_BINDING_IMMUTABLE";
      throw error;
    }
    if (!isAdmin) {
      assertStatePatchEntityScope(diff, (record) => visibleSiteIds.has(normalizeSiteId(recordSiteId(record))));
    }
  }
}

function refreshBatchStockCounts(batches = [], stock = []) {
  return calculateBatchStockCounts(batches, stock);
}

function preserveMissingById(currentItems, incomingItems, label) {
  if (!Array.isArray(currentItems) || !Array.isArray(incomingItems)) return incomingItems;
  const incomingIds = new Set(incomingItems.map((item) => item?.id).filter(Boolean));
  const preserved = currentItems.filter((item) => item?.id && !incomingIds.has(item.id));
  if (preserved.length > 0) {
    console.warn(`Preserved ${preserved.length} ${label}(s) missing from generic state POST`);
  }
  return preserved.length > 0 ? [...incomingItems, ...preserved] : incomingItems;
}

function mergeStockFromGenericPost(currentItems, incomingItems) {
  if (!Array.isArray(currentItems) || !Array.isArray(incomingItems)) return incomingItems;

  const incomingById = new Map(
    incomingItems
      .filter((item) => item?.id)
      .map((item) => [String(item.id), item])
  );

  return currentItems.map((currentItem) => {
    const incomingItem = incomingById.get(String(currentItem?.id ?? ""));
    if (!incomingItem) return currentItem;

    const next = { ...currentItem };
    if (["healthy", "feeding", "sick"].includes(incomingItem.status)) next.status = incomingItem.status;
    if (Object.prototype.hasOwnProperty.call(incomingItem, "sold")) next.sold = Boolean(incomingItem.sold);
    if (Object.prototype.hasOwnProperty.call(incomingItem, "notes")) next.notes = String(incomingItem.notes ?? "");
    return preserveLegacyStockCondition(next, currentItem);
  });
}

function mergeOperationLogsForGenericPost(currentLogs = [], incomingLogs = []) {
  const seen = new Set();
  return [
    ...(Array.isArray(incomingLogs) ? incomingLogs : []),
    ...(Array.isArray(currentLogs) ? currentLogs : []),
  ]
    .filter((log) => {
      const id = String(log?.id ?? "");
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => String(b?.time ?? "").localeCompare(String(a?.time ?? "")))
    .slice(0, MAX_OPERATION_LOGS);
}

function parseStateKeys(value = "") {
  const keys = String(value)
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  const invalid = keys.filter((key) => !STATE_KEY_SET.has(key));
  if (invalid.length > 0) throw new Error(`Invalid state key(s): ${invalid.join(", ")}`);
  return [...new Set(keys)];
}

function pickState(data = {}, keys = [], options = {}) {
  return keys.reduce((picked, key) => {
    if (key === "species" && options.liteSpecies && Array.isArray(data?.species)) {
      picked[key] = data.species.map((item) => ({
        id: item?.id ?? "",
        name: item?.name ?? "",
        scientificName: item?.scientificName ?? "",
        category: item?.category ?? "",
        commonNames: Array.isArray(item?.commonNames) ? item.commonNames : [],
        description: "",
        imageUrl: "",
      }));
    } else {
      picked[key] = data?.[key] ?? null;
    }
    return picked;
  }, {});
}

function getObjectId(item) {
  const id = item && typeof item === "object" ? item.id : undefined;
  return id === undefined || id === null || id === "" ? "" : String(id);
}

function hasObjectIds(items) {
  return Array.isArray(items) && items.some((item) => getObjectId(item));
}

function stableJson(value) {
  return JSON.stringify(value ?? null);
}

function withoutLegacyProductVisibility(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return product;
  const { publicVisible: _legacyPublicVisible, ...nextProduct } = product;
  return nextProduct;
}

function applyObjectDiff(currentItem = {}, baseItem = {}, incomingItem = {}) {
  if (!currentItem || typeof currentItem !== "object") return incomingItem;
  if (!baseItem || typeof baseItem !== "object") return incomingItem;
  if (!incomingItem || typeof incomingItem !== "object") return currentItem;

  let next = currentItem;
  const keys = new Set([...Object.keys(baseItem), ...Object.keys(incomingItem)]);
  for (const key of keys) {
    if (key === "id") continue;
    const baseValue = baseItem[key];
    const incomingValue = incomingItem[key];
    if (baseValue !== incomingValue && stableJson(baseValue) !== stableJson(incomingValue)) {
      if (next === currentItem) next = { ...currentItem };
      if (Object.prototype.hasOwnProperty.call(incomingItem, key)) {
        Object.defineProperty(next, key, { value: incomingValue, writable: true, enumerable: true, configurable: true });
      }
      else delete next[key];
    }
  }
  return next;
}

function mergeIdArrayPatch(currentItems, baseItems, incomingItems) {
  if (!hasObjectIds(currentItems) && !hasObjectIds(baseItems) && !hasObjectIds(incomingItems)) {
    return incomingItems;
  }
  const current = Array.isArray(currentItems) ? currentItems : [];
  const base = Array.isArray(baseItems) ? baseItems : [];
  const incoming = Array.isArray(incomingItems) ? incomingItems : [];
  const baseById = new Map(base.map((item) => [getObjectId(item), item]).filter(([id]) => id));
  const incomingById = new Map(incoming.map((item) => [getObjectId(item), item]).filter(([id]) => id));
  const currentIds = new Set(current.map(getObjectId).filter(Boolean));

  const merged = [];
  for (const currentItem of current) {
    const id = getObjectId(currentItem);
    if (!id) {
      merged.push(currentItem);
      continue;
    }
    const baseItem = baseById.get(id);
    const incomingItem = incomingById.get(id);
    if (baseItem && !incomingItem) continue;
    if (incomingItem) {
      merged.push(baseItem ? applyObjectDiff(currentItem, baseItem, incomingItem) : incomingItem);
    } else {
      merged.push(currentItem);
    }
  }

  for (const incomingItem of incoming) {
    const id = getObjectId(incomingItem);
    if (id && !currentIds.has(id)) merged.push(incomingItem);
  }
  return merged;
}

function mergeIdArrayPreserveMissing(currentItems, incomingItems) {
  if (!hasObjectIds(currentItems) && !hasObjectIds(incomingItems)) return incomingItems;
  const current = Array.isArray(currentItems) ? currentItems : [];
  const incoming = Array.isArray(incomingItems) ? incomingItems : [];
  const incomingIds = new Set(incoming.map(getObjectId).filter(Boolean));
  return [
    ...incoming,
    ...current.filter((item) => {
      const id = getObjectId(item);
      return id && !incomingIds.has(id);
    }),
  ];
}

function mergeIncomingState(current = {}, incoming = {}) {
  const next = { ...incoming };
  if (Array.isArray(current.stock) && Array.isArray(incoming.stock)) {
    next.stock = mergeStockFromGenericPost(current.stock, incoming.stock);
    next.batches = refreshBatchStockCounts(incoming.batches, next.stock);
  }
  if (Array.isArray(current.lossRecords) && Array.isArray(incoming.lossRecords)) {
    next.lossRecords = current.lossRecords;
  }
  if (Array.isArray(current.operationLogs) && Array.isArray(incoming.operationLogs)) {
    next.operationLogs = mergeOperationLogsForGenericPost(current.operationLogs, incoming.operationLogs);
  }
  if (Array.isArray(current.tankGroups) && Array.isArray(incoming.tankGroups)) {
    next.tankGroups = current.tankGroups;
  }
  if (Array.isArray(current.logs) && Array.isArray(incoming.logs)) {
    next.logs = current.logs;
  }
  for (const key of ["species", "products", "batches", "bioRecords", "customers", "orders", "shipments", "personnel"]) {
    if (Array.isArray(current[key]) && Array.isArray(incoming[key])) {
      next[key] = mergeIdArrayPreserveMissing(current[key], incoming[key]);
    }
  }
  return next;
}

function buildStatePatch(current = {}, patch = {}, basePatch = {}, incomingLogs = [], req) {
  const nextState = { ...current, ...patch };

  for (const key of Object.keys(patch)) {
    if (
      key !== "operationLogs" &&
      Array.isArray(current[key]) &&
      Array.isArray(patch[key]) &&
      (hasObjectIds(current[key]) || hasObjectIds(basePatch[key]) || hasObjectIds(patch[key]))
    ) {
      nextState[key] = Array.isArray(basePatch[key])
        ? mergeIdArrayPatch(current[key], basePatch[key], patch[key])
        : key === "stock"
          ? mergeStockFromGenericPost(current[key], patch[key])
          : mergeIdArrayPreserveMissing(current[key], patch[key]);
    }
  }

  if (Object.prototype.hasOwnProperty.call(patch, "stock") && Array.isArray(current.stock) && Array.isArray(patch.stock)) {
    nextState.batches = refreshBatchStockCounts(nextState.batches, nextState.stock);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "tankGroups") && Array.isArray(current.tankGroups)) {
    nextState.tankGroups = current.tankGroups;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "logs") && Array.isArray(current.logs)) {
    nextState.logs = current.logs;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "lossRecords") && Array.isArray(current.lossRecords)) {
    nextState.lossRecords = current.lossRecords;
  }
  nextState.operationLogs = mergeOperationLogsForGenericPost(
    current.operationLogs,
    [...incomingLogs, ...sanitizeOperationLogsForAuth(patch.operationLogs, req)]
  );
  return nextState;
}

function shippedOutStockIds(state = {}) {
  return projectedShippedOutStockIds({
    shipments: state.shipments,
    orders: state.orders,
    inventoryProjection: trustedInventoryProjectionStates.has(state) ? state.inventoryProjection : {},
  });
}

function isPhysicallyInTank(item, shippedIds) {
  return item && !item.lost && !isStockInTransfer(item) && !shippedIds.has(normalizeShipmentInventoryId(item.id));
}

function sanitizedMaintenanceDeltaForAuth(state = {}, delta = {}, account = {}) {
  const visible = siteVisibilityFilteredState(state, account);
  const allowedIds = (items) => new Set((Array.isArray(items) ? items : [])
    .map((item) => String(item?.id ?? "").trim())
    .filter(Boolean));
  const visibleStockIds = allowedIds(visible.stock);
  const visibleBatchIds = allowedIds(visible.batches);
  const visibleBioRecordIds = allowedIds(visible.bioRecords);
  const visibleLossRecordIds = allowedIds(visible.lossRecords);
  const filter = (items, ids) => (Array.isArray(items) ? items : [])
    .filter((item) => ids.has(String(item?.id ?? "").trim()));
  const visibleStockUpdates = filter(delta.stockUpdates, visibleStockIds);
  const visibleBioRecordUpdates = filter(delta.bioRecordUpdates, visibleBioRecordIds);
  const sanitizedTransfers = sanitizeTransferCollectionsForAuth(state, account, {
    stock: visibleStockUpdates,
    bioRecords: visibleBioRecordUpdates,
  });
  return {
    stockUpdates: sanitizedTransfers.stock,
    batchUpdates: filter(delta.batchUpdates, visibleBatchIds),
    bioRecordUpdates: sanitizedTransfers.bioRecords,
    lossRecordUpdates: filter(delta.lossRecordUpdates, visibleLossRecordIds),
  };
}

function requireMaintenanceSiteIds(req, state = {}, siteIds = [], message = "不能操作未授权场地的库存鱼") {
  for (const siteId of [...new Set((Array.isArray(siteIds) ? siteIds : [])
    .map((value) => String(value ?? "").trim())
    .filter(Boolean))]) {
    requireVisibleSiteForAuth(req, state, siteId, message);
  }
}

function stockTransferPoolItems(state = {}, documentSites = []) {
  const visible = new Set(documentSites);
  const products = new Map((Array.isArray(state.products) ? state.products : [])
    .map((product) => [String(product?.id ?? "").trim(), product]));
  const siteNames = new Map(getSitesFromState(state)
    .map((site) => [String(site?.id ?? "").trim(), String(site?.name ?? "").trim()]));
  return (Array.isArray(state.stock) ? state.stock : [])
    .filter(isStockInTransfer)
    .flatMap((item) => {
      const transfer = item?.tankTransfer;
      const transferId = stockTransferId(item);
      const stockItemId = String(item?.id ?? "").trim();
      if (!transferId || !stockItemId) return [];
      const product = products.get(String(item?.productId ?? "").trim()) ?? {};
      return [{
        stockItemId,
        transferId,
        ...(transfer.slipNo && (visible.has(transfer.fromSiteId) || visible.has(transfer.plannedSiteId))
          ? { slipNo: transfer.slipNo } : {}),
        ...(transfer.plannedSiteId ? { plannedSiteId: transfer.plannedSiteId, plannedSiteName: transfer.plannedSiteName } : {}),
        productId: String(item?.productId ?? "").trim(),
        productName: String(product?.name ?? "商品已删除"),
        size: String(product?.size ?? ""),
        origin: String(product?.origin ?? ""),
        imageUrl: String(product?.imageUrl ?? ""),
        code: String(item?.code ?? ""),
        status: String(item?.status ?? ""),
        sold: Boolean(item?.sold),
        fromSiteId: String(transfer?.fromSiteId ?? "").trim(),
        fromSiteName: siteNames.get(String(transfer?.fromSiteId ?? "").trim()) ?? "",
        fromSubTankId: String(transfer?.fromSubTankId ?? "").trim(),
        fromTankName: String(transfer?.fromTankName ?? ""),
        issuedAt: String(transfer?.issuedAt ?? ""),
        issuedBy: String(transfer?.issuedBy ?? ""),
        notes: String(transfer?.notes ?? ""),
      }];
    })
    .sort((left, right) => right.issuedAt.localeCompare(left.issuedAt) || left.stockItemId.localeCompare(right.stockItemId));
}

function isPublicMediaUrl(value) {
  const src = String(value ?? "").trim();
  if (!src) return false;
  if (src.startsWith("/uploads/")) return true;
  try {
    const url = new URL(src);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function publicMediaUrls(value, limit = 6) {
  return (Array.isArray(value) ? value : [])
    .map((item) => String(item ?? "").trim())
    .filter(isPublicMediaUrl)
    .slice(0, limit);
}

function publicCatalogMediaUrl(src) {
  const value = String(src ?? "").trim();
  if (!value) return "";
  return cosKeyFromUrl(value)
    ? publicMediaProxyPath(value, { secret: authTokenSecret })
    : value;
}

function publicCatalogMediaUrls(value, limit = 6) {
  return publicMediaUrls(value, limit).map(publicCatalogMediaUrl);
}

// The management picker needs just one still image per visible card. Never
// project a maintenance record, its text or an entire media list to the client.
function catalogStockPickerImageUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.length > 4096 || /[\u0000-\u001f\u007f]/u.test(raw)) return "";
  try {
    const parsed = new URL(raw, "http://fishroom.local");
    const path = decodeURIComponent(parsed.pathname);
    if (parsed.username || parsed.password || path.includes("\\") ||
        path.split("/").some((part) => part === ".." || part === PERSONNEL_PRIVATE_ATTACHMENT_DIRECTORY || part === NEW_CUSTOMER_EVIDENCE_DIRECTORY || part === VIDEO_DERIVATIVE_DIRECTORY) ||
        path.startsWith("/api/")) return "";
    if (raw.startsWith("/uploads/")) {
      const localPath = localUploadPathFromUrl(parsed.pathname);
      if (!localPath || isPersonnelPrivateAttachmentPath(uploadDir, localPath) || isVideoDerivativePath(uploadDir, localPath)) return "";
      if (!isSupportedImageMime(mimeForExtension(extname(localPath)))) return "";
      return parsed.pathname;
    }
    if (!["http:", "https:"].includes(parsed.protocol) || !/^https?:\/\//i.test(raw)) return "";
    // Raster formats only: SVG/HTML and video originals are not image previews.
    if (!isSupportedImageMime(mimeForExtension(extname(path)))) return "";
    return publicCatalogMediaUrl(raw);
  } catch {
    return "";
  }
}

function videoDerivativeSourceDescriptor(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.length > 4096 || raw.includes("\0")) return null;

  if (raw.startsWith("/uploads/")) {
    try {
      const parsed = new URL(raw, "http://fishroom.local");
      const canonicalUrl = parsed.pathname;
      const localPath = localUploadPathFromUrl(canonicalUrl);
      if (
        !localPath ||
        isPersonnelPrivateAttachmentPath(uploadDir, localPath) ||
        isVideoDerivativePath(uploadDir, localPath)
      ) return null;
      const relative = decodeURIComponent(canonicalUrl.replace(/^\/uploads\/?/, ""));
      if (
        relative === VIDEO_DERIVATIVE_DIRECTORY ||
        relative.startsWith(`${VIDEO_DERIVATIVE_DIRECTORY}/`)
      ) return null;
      if (!SUPPORTED_VIDEO_MIMES.has(mimeForExtension(extname(localPath)))) return null;
      return {
        type: "local",
        source: canonicalUrl,
        identity: `local:${relative}`,
        localPath,
      };
    } catch {
      return null;
    }
  }

  const cosKey = cosKeyFromUrl(raw);
  if (!cosKey || !SUPPORTED_VIDEO_MIMES.has(mimeForExtension(extname(cosKey)))) return null;
  return {
    type: "cos",
    source: objectUrlForKey(cosKey),
    identity: `cos:${cosKey}`,
    cosKey,
  };
}

function publicVideoDerivativeUrl(source, kind) {
  const descriptor = videoDerivativeSourceDescriptor(source);
  if (!descriptor) return "";
  try {
    return publicVideoDerivativeProxyPath(descriptor.source, kind, { secret: authTokenSecret });
  } catch {
    return "";
  }
}

function publicBioRecordPayload(record = {}, media = {}) {
  const photos = media.photos ?? publicMediaUrls(record?.photos, 6);
  const originals = photos.map(publicCatalogMediaUrl);
  const videos = media.videos ?? publicMediaUrls(record?.videos, 3);
  // Keep these arrays index-aligned with `videos`: clients can use a tiny
  // preview/poster in lists and full-length mobile playback in detail, while
  // retaining every original video reference.
  const videoPosters = videos.map((video) =>
    publicVideoDerivativeUrl(video, VIDEO_DERIVATIVE_KINDS.poster)
  );
  const videoPreviews = videos.map((video) =>
    publicVideoDerivativeUrl(video, VIDEO_DERIVATIVE_KINDS.preview)
  );
  const videoPlaybacks = videos.map((video) =>
    publicVideoDerivativeUrl(video, VIDEO_DERIVATIVE_KINDS.playback)
  );
  return {
    id: String(record?.id ?? ""),
    stockItemId: String(record?.stockItemId ?? ""),
    date: String(record?.date ?? ""),
    text: clampText(publicCareText(record), 220),
    sourceType: record?.sourceType === "dailyLog" ? "dailyCare" : "care",
    photoCount: photos.length,
    videoCount: videos.length,
    photos: originals,
    photoPreviews: photos.map((src, index) =>
      isPublicPhotoPreviewKey(cosKeyFromUrl(src)) ? originals[index] + "&preview=card" : ""
    ),
    videos: videos.map(publicCatalogMediaUrl),
    videoPosters,
    videoPreviews,
    videoPlaybacks,
  };
}

function cachedPublicProjection(cache, key, revision, now = Date.now()) {
  const entry = cache.get(key);
  if (!entry || entry.revision !== String(revision ?? "") || entry.expiresAt <= now) {
    if (entry) cache.delete(key);
    return { hit: false, value: null };
  }
  // Refresh insertion order so the bounded map behaves as an LRU cache.
  cache.delete(key);
  cache.set(key, entry);
  return { hit: true, value: entry.value };
}

function projectionKind(cache) {
  return cache === publicCatalogCache ? "catalog" : "bio-records";
}

async function readPublicProjection(cache, key, revision, res) {
  const local = cachedPublicProjection(cache, key, revision);
  if (local.hit) {
    const entry = cache.get(key);
    if (entry.redisCheckAt > Date.now()) {
      res?.setHeader("X-Fishroom-Cache", "memory");
      return local;
    }
    // One reader refreshes L1. Other readers can still serve this exact
    // revision if Redis is slow, down or has evicted the projection.
    entry.redisCheckAt = Date.now() + PUBLIC_REDIS_CHECK_MS;
  }
  const shared = await publicRedis.get(projectionKind(cache), key, revision);
  if (!shared) {
    const fallback = cachedPublicProjection(cache, key, revision);
    if (fallback.hit) res?.setHeader("X-Fishroom-Cache", "memory");
    return fallback;
  }
  const maxEntries = cache === publicCatalogCache ? Math.max(8, cache.size) : PUBLIC_BIO_CACHE_MAX_ENTRIES;
  rememberPublicProjection(cache, key, revision, shared.value, maxEntries, shared.expiresAt);
  res?.setHeader("X-Fishroom-Cache", "redis");
  return { hit: true, value: shared.value };
}

function storePublicProjection(cache, key, revision, value, maxEntries) {
  if (!revision) return;
  const expiresAt = Date.now() + PUBLIC_PROJECTION_CACHE_TTL_MS;
  rememberPublicProjection(cache, key, revision, value, maxEntries, expiresAt);
  // A slow/unavailable Redis must not hold a projection slot or delay the reply.
  void publicRedis.set(projectionKind(cache), key, revision, value, expiresAt);
}

function rememberPublicProjection(cache, key, revision, value, maxEntries, expiresAt) {
  cache.delete(key);
  const redisCheckAt = publicRedis.enabled && value != null ? Date.now() + PUBLIC_REDIS_CHECK_MS : expiresAt;
  cache.set(key, { revision: String(revision), expiresAt, redisCheckAt, value });
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

function publicCatalogProjectionFromRow(row = {}) {
  return {
    sites: Array.isArray(row.sites) ? row.sites : [],
    species: Array.isArray(row.species) ? row.species : [],
    speciesCategories: Array.isArray(row.species_categories) ? row.species_categories : [],
    speciesCategoryMajorMap: row.species_category_major_map && typeof row.species_category_major_map === "object"
      ? row.species_category_major_map
      : {},
    publicCatalogPolicy: normalizePublicCatalogPolicy(row.public_catalog_policy),
    products: Array.isArray(row.products) ? row.products : [],
    tankGroups: Array.isArray(row.tank_groups) ? row.tank_groups : [],
    stock: Array.isArray(row.stock) ? row.stock : [],
    orders: Array.isArray(row.orders) ? row.orders : [],
    shipments: Array.isArray(row.shipments) ? row.shipments : [],
    bioRecords: Array.isArray(row.bio_records) ? row.bio_records : [],
    specimenHistoryDigests: row.specimen_history_digests,
    batches: Array.isArray(row.public_batch_arrivals) ? row.public_batch_arrivals : [],
  };
}

function sendCatalog(req, res, catalog) {
  const previous = req.headers?.["x-fishroom-catalog"];
  if (!previous) return sendJson(req, res, 200, { ok: true, catalog });
  // Compare only the public JSON (including current media URLs), never expose
  // the private application's revision, change frequency or identity.
  let tag = catalogTags.get(catalog);
  if (!tag) {
    tag = createHash("sha256").update(JSON.stringify(catalog)).digest("base64url");
    catalogTags.set(catalog, tag);
  }
  sendJson(req, res, 200, previous === tag ? { ok: true, catalogTag: tag, unchanged: true } : { ok: true, catalogTag: tag, catalog });
}

async function detachedCatalogForSite(siteId, observedRevision) {
  return joinCatalog(JSON.stringify([siteId, observedRevision]), async () => {
    const release = await publicProjectionLimiter.acquire();
    try {
      const cached = cachedPublicProjection(publicCatalogCache, siteId, observedRevision);
      if (cached.hit) return { catalog: cached.value, revision: observedRevision };
      const row = await readDetachedCatalog(pool, stateId);
      const projection = publicCatalogProjectionFromRow(row);
      const catalog = buildPublicCatalog(projection, siteId);
      storePublicProjection(publicCatalogCache, siteId, row.version, catalog,
        Math.max(8, getSitesFromState(projection).length * 2));
      return { catalog, revision: row.version };
    } finally {
      release();
    }
  });
}

async function detachedPublicTimeline(siteId, stockItemId, revision, cacheKey) {
  return joinTimeline(JSON.stringify([cacheKey, revision]), async () => {
    // Cold detail requests share the global visibility calculation with the
    // catalog page. Always fence the indexed timeline to that exact snapshot.
    const cached = await readPublicProjection(publicCatalogCache, siteId, revision);
    let snapshot = cached.hit ? { catalog: cached.value, revision } : await detachedCatalogForSite(siteId, revision);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!snapshot.catalog.stock.some(item => item.id === stockItemId)) return null;
      const release = await publicProjectionLimiter.acquire();
      try {
        const { rows: [row] } = await pool.query(
          `SELECT (SELECT COALESCE(json_agg(record ORDER BY position), '[]'::json)
             FROM app_bio_records WHERE state_id=$1 AND record->>'stockItemId'=$2
             AND record->'publicHidden' IS DISTINCT FROM 'true'::jsonb) AS timeline
           FROM app_state WHERE id=$1 AND revision=$3::bigint`, [stateId, stockItemId, snapshot.revision]);
        if (row) {
          const records = publicBioRecordTimeline(row.timeline, stockItemId);
          storePublicProjection(publicBioRecordsCache, cacheKey, snapshot.revision, records, PUBLIC_BIO_CACHE_MAX_ENTRIES);
          return records;
        }
      } finally {
        release();
      }
      if (!attempt) {
        const latest = await pool.query("SELECT revision::text AS version FROM app_state WHERE id = $1", [stateId]);
        snapshot = await detachedCatalogForSite(siteId, latest.rows[0]?.version);
      }
    }
    // Sustained concurrent writes: let the caller use its original
    // single-statement consistent read instead of mixing revisions.
    return undefined;
  });
}

function uniqueNonEmptyEntityIds(items = []) {
  const counts = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item?.id ?? "").trim();
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count === 1).map(([id]) => id));
}

function publicRecordDateSortValue(record = {}) {
  const text = String(record?.date ?? "").trim();
  const milliseconds = Date.parse(text);
  return { text, milliseconds: Number.isFinite(milliseconds) ? milliseconds : null };
}

function publicRecordIsLater(candidate = {}, current = {}) {
  const left = publicRecordDateSortValue(candidate);
  const right = publicRecordDateSortValue(current);
  if (left.milliseconds !== null && right.milliseconds !== null && left.milliseconds !== right.milliseconds) {
    return left.milliseconds > right.milliseconds;
  }
  if (left.milliseconds !== null && right.milliseconds === null) return true;
  if (left.milliseconds === null && right.milliseconds !== null) return false;
  return left.text.localeCompare(right.text) > 0;
}

function latestPublicMediaByStockId(records = [], allowedStockIds = new Set()) {
  const latest = new Map();
  const latestPhotos = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    if (record?.publicHidden === true) continue;
    const stockItemId = String(record?.stockItemId ?? "").trim();
    if (!allowedStockIds.has(stockItemId)) continue;
    const photos = publicMediaUrls(record?.photos, 6);
    const videos = publicMediaUrls(record?.videos, 3);
    if (photos.length === 0 && videos.length === 0) continue;
    if (photos.length > 0) {
      const currentPhoto = latestPhotos.get(stockItemId);
      if (!currentPhoto || publicRecordIsLater(record, currentPhoto.record)) {
        latestPhotos.set(stockItemId, { record, photos });
      }
    }
    const current = latest.get(stockItemId);
    if (!current || publicRecordIsLater(record, current.record)) {
      latest.set(stockItemId, { record, photos, videos });
    }
  }
  // The catalog intentionally keeps one compact maintenance record per fish.
  // If the newest record is video-only, retain the newest real photo as its
  // static card fallback instead of forcing every list card to generate a
  // poster (or falling back to a generic product image).
  for (const [stockItemId, media] of latest) {
    if (media.photos.length > 0) continue;
    const photoMedia = latestPhotos.get(stockItemId);
    if (photoMedia) media.photos = photoMedia.photos;
  }
  return latest;
}

function buildGlobalPublicCatalogSelection(state = {}) {
  const normalizedState = normalizePickupShipmentsForState(state);
  const sourceStock = Array.isArray(normalizedState.stock) ? normalizedState.stock : [];
  const uniqueStockIds = uniqueNonEmptyEntityIds(sourceStock);
  const globalState = siteFilteredState({
    ...normalizedState,
    // A duplicated stock ID is ambiguous across sites. Exclude every copy from
    // the public catalog instead of letting array order choose one identity.
    stock: sourceStock.filter((item) => uniqueStockIds.has(String(item?.id ?? "").trim())),
  }, ALL_SITE_ID);
  const shippedIds = shippedOutStockIds(globalState);
  const activeOrderStockIds = orderActiveStockIds(globalState);
  const species = Array.isArray(globalState.species) ? globalState.species : [];
  const products = Array.isArray(globalState.products) ? globalState.products : [];
  const stock = Array.isArray(globalState.stock) ? globalState.stock : [];
  const bioRecords = Array.isArray(globalState.bioRecords) ? globalState.bioRecords : [];
  const knownProductIds = new Set(
    products
      .map((product) => String(product?.id ?? ""))
      .filter(Boolean)
  );
  const eligibleStock = stock.filter((item) =>
    !item?.sold &&
    item?.status !== "sick" &&
    !activeOrderStockIds.has(String(item?.id ?? "")) &&
    isPhysicallyInTank(item, shippedIds) &&
    knownProductIds.has(String(item?.productId ?? ""))
  );
  const eligibleStockIds = new Set(eligibleStock.map((item) => String(item?.id ?? "")).filter(Boolean));
  const latestMediaByStockId = latestPublicMediaByStockId(bioRecords, eligibleStockIds);
  const allSpeciesCategories = species
    .map((item) => String(item?.category ?? "").trim())
    .filter(Boolean);
  const completeCategoryMajorMap = normalizePublicCatalogCategoryMajorMap(
    allSpeciesCategories,
    globalState.speciesCategoryMajorMap
  );
  const selectedStock = selectPublicCatalogStock({
    stock: eligibleStock,
    products,
    species,
    speciesCategoryMajorMap: completeCategoryMajorMap,
    publicCatalogPolicy: globalState.publicCatalogPolicy,
    latestMediaAtByStockId: new Map(
      [...latestMediaByStockId].map(([stockItemId, media]) => [stockItemId, media.record?.date])
    ),
  });
  return {
    globalState,
    species,
    products,
    latestMediaByStockId,
    completeCategoryMajorMap,
    selectedStock,
  };
}

function buildPublicCatalog(state = {}, siteId = ALL_SITE_ID) {
  const selection = buildGlobalPublicCatalogSelection(state);
  const scopedState = siteFilteredState({
    ...selection.globalState,
    stock: selection.selectedStock,
  }, siteId);
  const species = selection.species;
  const products = selection.products;
  const latestMediaByStockId = selection.latestMediaByStockId;
  const completeCategoryMajorMap = selection.completeCategoryMajorMap;
  const sellableStock = publicCatalogStockWithArrivalDates(
    Array.isArray(scopedState.stock) ? scopedState.stock : [], state.batches, products
  );
  const siteNames = new Map(getSitesFromState(scopedState).map((site) => [site.id, site.name]));
  const specimenGroupKeys = publicSpecimenGroupKeys(
    sellableStock, state.specimenHistoryDigests, authTokenSecret
  );
  const sellableStockIds = new Set(sellableStock.map((item) => String(item?.id ?? "")).filter(Boolean));
  const sellableProductIds = new Set(sellableStock.map((item) => String(item?.productId ?? "")).filter(Boolean));
  const availableProducts = products.filter((product) =>
    sellableProductIds.has(String(product?.id ?? ""))
  );
  const productIds = new Set(availableProducts.map((product) => String(product?.id ?? "")).filter(Boolean));
  const speciesIds = new Set(availableProducts.map((product) => String(product?.speciesId ?? "")).filter(Boolean));
  const categorySet = new Set(
    species
      .filter((item) => speciesIds.has(String(item?.id ?? "")))
      .map((item) => String(item?.category ?? "").trim())
      .filter(Boolean)
  );
  const storedCategories = Array.isArray(scopedState.speciesCategories) ? scopedState.speciesCategories : [];
  const speciesCategories = [
    ...storedCategories.map((item) => String(item ?? "").trim()).filter((item) => item && categorySet.has(item)),
    ...[...categorySet].filter((item) => !storedCategories.includes(item)),
  ];
  const speciesCategoryMajorMap = normalizePublicCatalogCategoryMajorMap(
    speciesCategories,
    completeCategoryMajorMap
  );

  return {
    majorCategories: PUBLIC_CATALOG_MAJOR_CATEGORIES,
    speciesCategories,
    speciesCategoryMajorMap,
    species: species
      .filter((item) => speciesIds.has(String(item?.id ?? "")))
      .map((item) => ({
        id: String(item?.id ?? ""),
        name: String(item?.name ?? ""),
        scientificName: String(item?.scientificName ?? ""),
        category: String(item?.category ?? ""),
        commonNames: Array.isArray(item?.commonNames) ? item.commonNames.map(String).slice(0, 6) : [],
        description: clampText(item?.description ?? "", 260),
        imageUrl: publicCatalogMediaUrl(item?.imageUrl),
      })),
    products: availableProducts
      .filter((item) => productIds.has(String(item?.id ?? "")))
      .map((item) => ({
        id: String(item?.id ?? ""),
        speciesId: String(item?.speciesId ?? ""),
        name: String(item?.name ?? ""),
        size: String(item?.size ?? ""),
        origin: String(item?.origin ?? ""),
        imageUrl: publicCatalogMediaUrl(item?.imageUrl),
        defaultPrice: Number(item?.defaultPrice ?? 0),
      })),
    stock: sellableStock.map((item) => {
      const tank = findSubTank(scopedState, item?.subTankId);
      const notes = publicStockNotes(item, tank);
      const effectiveSiteId = stockSiteId(scopedState, item);
      return {
        id: String(item?.id ?? ""),
        productId: String(item?.productId ?? ""),
        siteId: effectiveSiteId,
        siteName: siteNames.get(effectiveSiteId) || effectiveSiteId,
        code: String(item?.code ?? ""),
        notes,
        // A fish with a private note must still be listed individually.
        specimenGroupKey: !notes && String(item?.notes ?? "").trim()
          ? "" : specimenGroupKeys.get(String(item?.id ?? "")) || "",
        status: item?.status === "feeding" ? "feeding" : "healthy",
        inDate: String(item?.inDate ?? ""),
        basePrice: Number(item?.basePrice ?? 0),
      };
    }),
    bioRecords: [...latestMediaByStockId]
      .filter(([stockItemId]) => sellableStockIds.has(stockItemId))
      .map(([, media]) => media)
      .sort((a, b) =>
        String(b?.record?.date ?? "").localeCompare(String(a?.record?.date ?? "")) ||
        String(a?.record?.id ?? "").localeCompare(String(b?.record?.id ?? ""))
      )
      .map((media) => publicBioRecordPayload(media.record, media)),
  };
}

function buildPublicBioRecordsForStock(state = {}, siteId = ALL_SITE_ID, stockItemId = "") {
  const selection = buildGlobalPublicCatalogSelection(state);
  const scopedState = siteFilteredState({
    ...selection.globalState,
    stock: selection.selectedStock,
  }, siteId);
  const targetId = String(stockItemId ?? "").trim();
  const selectedStockIds = new Set((Array.isArray(scopedState.stock) ? scopedState.stock : [])
    .map((item) => String(item?.id ?? "").trim())
    .filter(Boolean));
  if (!selectedStockIds.has(targetId)) return null;
  return publicBioRecordTimeline(selection.globalState.bioRecords, targetId);
}

function publicBioRecordTimeline(rows, targetId) {
  const records = Array.isArray(rows) ? rows : [];
  try {
    assertUniqueBioRecordIds(records.filter((record) => String(record?.stockItemId ?? "") === targetId));
  } catch (error) {
    if (error instanceof BioRecordConflictError) return null;
    throw error;
  }
  return records
    .filter((record) => record?.publicHidden !== true && String(record?.stockItemId ?? "") === targetId)
    .sort((a, b) =>
      String(a?.date ?? "").localeCompare(String(b?.date ?? "")) ||
      String(a?.id ?? "").localeCompare(String(b?.id ?? ""))
    )
    .map((record) => publicBioRecordPayload(record));
}

function normalizePickupShipmentRecord(shipment = {}) {
  if (shipment?.shipMethod !== "pickup" || shipment?.packingWorkflowVersion === 1) return shipment;
  const next = {
    ...shipment,
    carrier: String(shipment.carrier ?? "").trim() || "上门自取",
    status: "delivered",
    actualShippingFee: 0,
  };
  if (!next.shippedAt) {
    next.shippedAt = String(shipment.createdAt ?? shipment.shipDate ?? shipment.outboundDate ?? nowDatetimeInChina());
  }
  if (!next.deliveredAt) {
    next.deliveredAt = next.shippedAt;
  }
  return stableJson(next) === stableJson(shipment) ? shipment : next;
}

function normalizePickupShipmentsForState(state = {}) {
  if (!state || typeof state !== "object" || !Array.isArray(state.shipments)) return state;
  let changed = false;
  const shipments = state.shipments.map((shipment) => {
    const normalized = normalizePickupShipmentRecord(shipment);
    if (normalized !== shipment) changed = true;
    return normalized;
  });
  return changed ? { ...state, shipments } : state;
}

function todayInChina() {
  return businessDate();
}

function nowDatetimeInChina() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19);
}

function addDaysToDateString(dateString, days) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function datePart(value) {
  const raw = String(value ?? "").trim();
  const date = raw.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
}

function isDateOnOrBefore(value, threshold) {
  const date = datePart(value);
  return !!date && date <= threshold;
}

function msUntilNextChinaTime(hour = 4, minute = 0) {
  const chinaNowMs = Date.now() + 8 * 60 * 60 * 1000;
  const chinaNow = new Date(chinaNowMs);
  let targetMs = Date.UTC(
    chinaNow.getUTCFullYear(),
    chinaNow.getUTCMonth(),
    chinaNow.getUTCDate(),
    hour,
    minute,
    0,
    0
  );
  if (targetMs <= chinaNowMs) targetMs += 24 * 60 * 60 * 1000;
  return targetMs - chinaNowMs;
}

function buildLossRows(state = {}, productById = new Map(), speciesById = new Map()) {
  const stock = Array.isArray(state.stock) ? state.stock : [];
  const lossRecords = Array.isArray(state.lossRecords) ? state.lossRecords : [];
  const explicitIds = new Set(lossRecords.map((record) => String(record?.stockItemId ?? "")).filter(Boolean));
  const fallbackRecords = stock
    .filter((item) => item?.lost && !explicitIds.has(String(item?.id ?? "")))
    .map((item) => ({
      id: `loss-${item.id}`,
      stockItemId: item.id,
      date: item.lossDate ?? item.inDate,
      reason: item.lossReason ?? "",
      proofPhotos: Array.isArray(item.lossProof) ? item.lossProof : [],
      operator: "",
    }));

  return [...lossRecords, ...fallbackRecords]
    .map((record) => {
      const stockItem = stock.find((item) => String(item?.id ?? "") === String(record?.stockItemId ?? ""));
      const product = stockItem ? productById.get(stockItem.productId) : null;
      const itemSpecies = product ? speciesById.get(product.speciesId) : null;
      return {
        record,
        stockItem,
        product,
        species: itemSpecies,
        date: String(record?.date ?? stockItem?.lossDate ?? "").slice(0, 10),
        ...lossStockPriceDetail(stockItem),
        isFish: isFishInventoryItem(product, itemSpecies),
      };
    })
    .filter((row) => row.date && row.stockItem && row.isFish);
}

function buildDailyLossData(state = {}, dates = [], productById = new Map(), speciesById = new Map()) {
  const stock = Array.isArray(state.stock) ? state.stock : [];
  const shipments = Array.isArray(state.shipments) ? state.shipments : [];
  const batches = Array.isArray(state.batches) ? state.batches : [];
  const batchById = new Map(batches.map((batch) => [String(batch?.id ?? ""), batch]));
  const lossRows = buildLossRows(state, productById, speciesById);
  const lossDateByStockId = new Map();
  for (const row of lossRows) {
    const stockId = String(row.stockItem?.id ?? "");
    if (!stockId) continue;
    const current = lossDateByStockId.get(stockId);
    if (!current || row.date < current) lossDateByStockId.set(stockId, row.date);
  }
  for (const item of stock) {
    const stockId = String(item?.id ?? "");
    const itemLossDate = String(item?.lossDate ?? "").slice(0, 10);
    if (!stockId || !itemLossDate) continue;
    const current = lossDateByStockId.get(stockId);
    if (!current || itemLossDate < current) lossDateByStockId.set(stockId, itemLossDate);
  }

  const shippedDateByStockId = new Map(
    Object.entries(
      state?.inventoryProjection?.outDateByStockId && typeof state.inventoryProjection.outDateByStockId === "object"
        ? state.inventoryProjection.outDateByStockId
        : {}
    ).map(([id, date]) => [normalizeShipmentInventoryId(id), String(date ?? "").slice(0, 10)])
      .filter(([id, date]) => id && /^\d{4}-\d{2}-\d{2}$/.test(date))
  );
  for (const shipment of shipments) {
    if (!shipment || shipment.status === "preparing") continue;
    const date = String(shipment.outboundDate ?? shipment.shipDate ?? shipment.createdAt ?? "").slice(0, 10);
    if (!date) continue;
    for (const rawId of Array.isArray(shipment.itemStockIds) ? shipment.itemStockIds : []) {
      const stockId = normalizeShipmentInventoryId(rawId);
      if (!stockId) continue;
      const current = shippedDateByStockId.get(stockId);
      if (!current || date < current) shippedDateByStockId.set(stockId, date);
    }
  }

  const fishStock = stock.filter((item) => {
    const product = productById.get(item?.productId);
    const itemSpecies = product ? speciesById.get(product.speciesId) : undefined;
    return isFishInventoryItem(product, itemSpecies);
  });
  const fishStockByBatchId = new Map();
  for (const item of fishStock) {
    const batchId = String(item?.batchId ?? "");
    if (!batchId) continue;
    if (!fishStockByBatchId.has(batchId)) fishStockByBatchId.set(batchId, []);
    fishStockByBatchId.get(batchId).push(item);
  }
  const lossStockIdsByBatchId = new Map();
  for (const row of lossRows) {
    const batchId = String(row.stockItem?.batchId ?? "");
    const stockId = String(row.stockItem?.id ?? "");
    if (!batchId || !stockId) continue;
    if (!lossStockIdsByBatchId.has(batchId)) lossStockIdsByBatchId.set(batchId, new Set());
    lossStockIdsByBatchId.get(batchId).add(stockId);
  }

  function tankNameForLossRow(row = {}) {
    const record = row.record ?? {};
    const explicitTankName = String(record?.tankName ?? "").trim();
    if (explicitTankName) return explicitTankName;
    const snapshotName = [record?.tankGroupName, record?.subTankName]
      .map((part) => String(part ?? "").trim())
      .filter(Boolean)
      .join(" / ");
    if (snapshotName) return snapshotName;
    const subTankId = String(row.stockItem?.subTankId ?? "").trim();
    return subTankId ? subTankDisplayName(state, subTankId) : "未知缸位";
  }

  return dates.map((date) => {
    const seenLossIds = new Set();
    const rowsForDate = lossRows.filter((row) => {
      const stockId = String(row.stockItem?.id ?? "");
      if (row.date !== date || !stockId || seenLossIds.has(stockId)) return false;
      seenLossIds.add(stockId);
      return true;
    });
    const stockBase = fishStock.filter((item) => {
      const stockId = String(item?.id ?? "");
      const inDate = String(item?.inDate ?? "").slice(0, 10);
      if (!stockId || !inDate || inDate > date) return false;
      const lossDate = lossDateByStockId.get(stockId);
      if (lossDate && lossDate < date) return false;
      const shippedDate = shippedDateByStockId.get(stockId);
      if (shippedDate && shippedDate < date) return false;
      return true;
    }).length;
    const lostCount = rowsForDate.length;
    const estimatedValue = rowsForDate.reduce((sum, row) => sum + Number(row.estimatedValue || 0), 0);
    const lossDetails = rowsForDate.map((row) => {
      const stockItem = row.stockItem ?? {};
      const product = row.product ?? {};
      const species = row.species ?? {};
      const batch = batchById.get(String(stockItem?.batchId ?? "")) ?? {};
      return {
        id: String(row.record?.id ?? stockItem?.id ?? ""),
        stockItemId: String(stockItem?.id ?? ""),
        productName: String(product?.name ?? "未命名商品"),
        speciesName: String(species?.name ?? ""),
        size: String(product?.size ?? ""),
        origin: String(product?.origin ?? ""),
        tankName: tankNameForLossRow(row),
        batchNo: String(batch?.batchNo ?? ""),
        supplier: String(batch?.supplier ?? ""),
        arrivalDate: String(batch?.arrivalDate ?? ""),
        reason: String(row.record?.reason ?? stockItem?.lossReason ?? ""),
        estimatedValue: Number(row.estimatedValue || 0),
        isPriceMissing: row.isPriceMissing === true,
        pricingSnapshot: lossPricingSnapshot(stockItem),
        canEditPrice: stockItem.lost === true,
        code: String(stockItem?.code ?? ""),
      };
    });
    const batchArrivals = batches
      .filter((batch) => String(batch?.arrivalDate ?? "").slice(0, 10) === date)
      .map((batch) => {
        const batchId = String(batch?.id ?? "");
        const batchStock = fishStockByBatchId.get(batchId) ?? [];
        const reportedStockedCount = Number(batch?.stockedCount);
        const reportedLossCount = Number(batch?.lossCount);
        return {
          id: batchId,
          batchNo: String(batch?.batchNo ?? ""),
          supplier: String(batch?.supplier ?? ""),
          arrivalDate: String(batch?.arrivalDate ?? ""),
          stockedCount: Number.isFinite(reportedStockedCount) && reportedStockedCount > 0
            ? reportedStockedCount
            : batchStock.length,
          lossCount: Number.isFinite(reportedLossCount) && reportedLossCount > 0
            ? reportedLossCount
            : (lossStockIdsByBatchId.get(batchId)?.size ?? 0),
          bioFee: Number(batch?.bioFee || 0),
          shippingFee: Number(batch?.shippingFee || 0),
          ...(Number.isFinite(batch?.totalCost) ? { totalCost: batch.totalCost } : {}),
          ...(batch?.procurement?.status === "draft" && !Number.isFinite(batch?.totalCost) ? { costPending: true } : {}),
        };
      });
    return {
      date,
      label: date.slice(5).replace("-", "/"),
      lostCount,
      stockBase,
      lossRate: stockBase > 0 ? lostCount / stockBase * 100 : 0,
      estimatedValue,
      lossDetails,
      batchArrivals,
    };
  });
}

function isValidDashboardSalesOrder(order = {}) {
  return order?.status !== "cancelled" && order?.status !== "damaged";
}

function isOfflinePickupDashboardOrder(order = {}, orderShipments = []) {
  const source = String(order?.source ?? "").trim();
  return source === "线下" ||
    source === "线下自提" ||
    (!source && orderShipments.some((shipment) => shipment?.shipMethod === "pickup"));
}

function buildDashboardSummary(state = {}, options = {}) {
  const today = todayInChina();
  const { dates: dailyDates, startDate, endDate, financeDays } = resolveDashboardDateRange(options, today);
  const siteId = normalizeSiteScope(options.siteId);
  const scopedState = siteFilteredState(state, siteId);
  const shippedIds = shippedOutStockIds(scopedState);
  const products = Array.isArray(scopedState.products) ? scopedState.products : [];
  const species = Array.isArray(scopedState.species) ? scopedState.species : [];
  const stock = Array.isArray(scopedState.stock) ? scopedState.stock : [];
  const tankGroups = Array.isArray(scopedState.tankGroups) ? scopedState.tankGroups : [];
  const operationalOrders = Array.isArray(scopedState.orders) ? scopedState.orders : [];
  const { orders, shipments: salesShipments } = salesForSite(state.orders, state.shipments, siteId);
  const shipments = Array.isArray(scopedState.shipments) ? scopedState.shipments : [];
  const personnel = Array.isArray(scopedState.personnel) ? scopedState.personnel : [];
  const customers = Array.isArray(scopedState.customers) ? scopedState.customers : [];
  const shipmentsByOrderId = indexShipmentsByOrder(salesShipments);
  const productById = new Map(products.map((product) => [product?.id, product]));
  const speciesById = new Map(species.map((item) => [item?.id, item]));
  const inTankFishStock = stock
    .filter((item) => isPhysicallyInTank(item, shippedIds))
    .filter((item) => {
      const product = productById.get(item?.productId);
      const itemSpecies = product ? speciesById.get(product.speciesId) : undefined;
      return isFishInventoryItem(product, itemSpecies);
    });
  const healthyFishInventory = healthyFishInventoryMetrics({
    stock,
    products,
    species,
    outStockIds: shippedIds,
  });
  const financeOptions = {
    orders,
    shipments: salesShipments,
    shipmentsByOrderId,
    isPaymentVerified,
    amountForOrder: calcAmountDueForOrder,
    isPlatformOrderSource,
    isValidSalesOrder: isValidDashboardSalesOrder,
    isOfflinePickupOrder: isOfflinePickupDashboardOrder,
  };
  const { dailyFinanceData, salesMetricWarnings } = buildDashboardSalesMetrics({ ...financeOptions, dates: dailyDates });
  const dailyLossData = buildDashboardLossSeries({
    dates: dailyDates,
    // Resolve the event site before scoping: a stock item may have moved since
    // its loss record was captured, but that must not rewrite loss history.
    stock: state.stock,
    lossRecords: state.lossRecords,
    shipments: state.shipments,
    batches: state.batches,
    products,
    species,
    tankGroups: state.tankGroups,
    sites: getSitesFromState(state),
    siteId,
    defaultSiteId: DEFAULT_SITE_ID,
    inventoryProjection: state.inventoryProjection,
    isFishInventoryItem,
    normalizeInventoryId: normalizeShipmentInventoryId,
  });
  const salesperson = buildDashboardSalespersonSeries({
    dates: dailyDates,
    orders,
    shipmentsByOrderId,
    personnel,
    customers,
    isPlatformOrderSource,
    isPersonnelResigned,
    platformOrderDisplayName: (order) => `${orderSourceLabel(order?.source) || "平台"}订单${platformOrderNoForOrder(order) ? ` ${platformOrderNoForOrder(order)}` : ""}`,
  });
  const focusOptions = buildDashboardFocusOptions({ species, products, stock, outStockIds: shippedIds });
  const defaultFocusOption = focusOptions.species[0] ?? focusOptions.product[0] ?? null;
  const defaultFocusMode = focusOptions.species[0] ? "species" : "product";
  const defaultFocus = defaultFocusOption
    ? buildDashboardFocusDetail({
        mode: defaultFocusMode,
        id: defaultFocusOption.id,
        today,
        species,
        products,
        stock,
        orders,
        outStockIds: shippedIds,
      })
    : null;
  const todayFinance = dailyFinanceData.find((point) => point.date === today)
    ?? buildDashboardSalesMetrics({ ...financeOptions, dates: [today] }).dailyFinanceData[0];

  return {
    today,
    todayReceived: todayFinance.received,
    todayUnshippedRefund: todayFinance.unshippedRefund,
    todayShippedDamage: todayFinance.shippedDamage,
    todayRefunded: todayFinance.unshippedRefund,
    todayShippedOut: shipments
      .filter((shipment) => shipment?.shipDate === today && shipment?.status !== "preparing")
      .reduce((sum, shipment) => sum + (Array.isArray(shipment?.itemStockIds) ? shipment.itemStockIds.length : 0), 0),
    inFishStock: inTankFishStock.length,
    sick: inTankFishStock.filter((item) => item?.status === "sick").length,
    inTankSold: inTankFishStock.filter((item) => item?.sold).length,
    inTankSick: inTankFishStock.filter((item) => !item?.sold && item?.status === "sick").length,
    inTankNormal: inTankFishStock.filter((item) => !item?.sold && item?.status !== "sick").length,
    healthyFishStockValue: healthyFishInventory.value,
    healthyFishStockCount: healthyFishInventory.count,
    healthyFishUnpricedCount: healthyFishInventory.unpricedCount,
    tankGroupCount: tankGroups.length,
    subTankCount: tankGroups.reduce((count, group) => count + (Array.isArray(group?.subTanks) ? group.subTanks.length : 0), 0),
    activeOrders: operationalOrders.filter((order) => !["cancelled", "completed", "damaged"].includes(order?.status)).length,
    totalRevenue: orders
      .filter((order) => order?.status !== "cancelled" && order?.status !== "damaged")
      .reduce((sum, order) => sum + (Array.isArray(order?.items) ? order.items : []).reduce((itemSum, item) => itemSum + Number(item?.price || 0), 0), 0),
    pendingShipments: shipments.filter((shipment) => shipment?.status === "preparing" || shipment?.status === "outbound" || shipment?.status === "shipped").length,
    financeDays,
    startDate,
    endDate,
    siteId,
    dailyFinanceData,
    salesMetricWarnings,
    dailyLossData,
    dailySalespersonData: salesperson.dailySalespersonData,
    salespersonOptions: salesperson.salespersonOptions,
    focusOptions,
    defaultFocus,
  };
}

function numberFromEnv(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signAuthPayload(payload) {
  return createHmac("sha256", authTokenSecret).update(payload).digest("base64url");
}

function fullPermissionsValue() {
  return Object.fromEntries(PERMISSION_MODULE_KEYS.map((module) => [
    module,
    Object.fromEntries(PERMISSION_ACTIONS.map((action) => [action, true])),
  ]));
}

function emptyPermissionsValue() {
  return Object.fromEntries(PERMISSION_MODULE_KEYS.map((module) => [
    module,
    Object.fromEntries(PERMISSION_ACTIONS.map((action) => [action, false])),
  ]));
}

function normalizePermissionsForStorage(permissions) {
  return Object.fromEntries(PERMISSION_MODULE_KEYS.map((module) => [
    module,
    Object.fromEntries(PERMISSION_ACTIONS.map((action) => [
      action,
      permissions?.[module]?.[action] === true,
    ])),
  ]));
}

function normalizeLegacyPermissionsForStorage(permissions) {
  const full = fullPermissionsValue();
  return Object.fromEntries(PERMISSION_MODULE_KEYS.map((module) => [
    module,
    Object.fromEntries(PERMISSION_ACTIONS.map((action) => [
      action,
      permissions?.[module]?.[action] ?? (module === "finance" ? false : full[module][action]),
    ])),
  ]));
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString("base64url");
  const hash = (await scryptAsync(String(password), salt, 32)).toString("base64url");
  return `${PASSWORD_HASH_PREFIX}${salt}$${hash}`;
}

function constantTimeStringEqual(a = "", b = "") {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

async function verifyPassword(storedPassword, candidatePassword) {
  const stored = String(storedPassword ?? "");
  const candidate = String(candidatePassword ?? "");
  if (!stored || !candidate) return false;
  if (stored.startsWith(PASSWORD_HASH_PREFIX)) {
    const parts = stored.split("$");
    if (parts.length !== 4) return false;
    const [, version, salt, expectedHash] = parts;
    if (version !== "1" || !salt || !expectedHash) return false;
    const actualHash = (await scryptAsync(candidate, salt, 32)).toString("base64url");
    return constantTimeStringEqual(actualHash, expectedHash);
  }
  return constantTimeStringEqual(stored, candidate);
}

function passwordNeedsRehash(storedPassword) {
  return !String(storedPassword ?? "").startsWith(PASSWORD_HASH_PREFIX);
}

function credentialDigest(username, password) {
  return createHash("sha256").update(`${String(username ?? "").trim()}:${String(password ?? "")}`).digest("hex");
}

function sessionVersionForAccount(account = {}) {
  const value = Number(account?.sessionVersion ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function isDefaultCredential(username, password) {
  return DEFAULT_CREDENTIAL_DIGESTS.has(credentialDigest(username, password));
}

function publicUserFromAccount(account = {}, state = null) {
  if (!isPersonnelAccountEnabled(account)) return null;
  const username = String(account.username ?? "").trim();
  const role = normalizeAccountRole(account.accessRole);
  if (!username || (isInventoryOnly(account) && account.accessRole !== "staff")) return null;
  if (role === "admin") return { username, role };
  const sites = state && Array.isArray(state.sites) ? getSitesFromState(state) : [];
  const visibleSiteIds = normalizeVisibleSiteIds(isInventoryOnly(account) ? account.inventoryOnlySiteIds : account.visibleSiteIds, sites);
  return visibleSiteIds.length > 0 ? { username, role, visibleSiteIds } : null;
}

function authAccountPermissionSummary(account = {}) {
  if (!isPersonnelAccountEnabled(account)) return null;
  const username = String(account.username ?? "").trim();
  if (!username) return null;
  const accessRole = normalizeAccountRole(account.accessRole);
  const permissions = accessRole === "admin"
    ? fullPermissionsValue()
    : permissionsForAccountRole(accessRole, normalizePermissionsForStorage(account.permissions));
  if (accessRole !== "admin") permissions.accounts = emptyPermissionsValue().accounts;
  return {
    personnelId: String(account?.id ?? ""),
    username,
    accessRole,
    accountEnabled: true,
    ...(isInventoryOnly(account) ? { inventoryOnly: true, permissions: emptyPermissionsValue() } : { permissions }),
  };
}

function isPersonnelResigned(person = {}) {
  return person?.employmentStatus === "resigned" || Boolean(person?.resignedAt);
}

function sanitizePersonnelRecordForResponse(person = {}, req, options = {}) {
  if (!person || typeof person !== "object") return person;
  const username = String(person.username ?? "");
  const isAdmin = req?.auth?.account?.accessRole === "admin";
  const isCurrentUser = username && username === req?.auth?.user?.username;
  const { password, sessionVersion, inventoryOnlySiteIds, ...safePerson } = person;
  if (isInventoryOnly(person)) {
    safePerson.inventoryOnly = true;
    safePerson.visibleSiteIds = inventoryOnlySiteIds;
    safePerson.permissions = emptyPermissionsValue();
  }
  safePerson.missingProfileFields = missingPersonnelRecordFields(person);
  safePerson.profileComplete = safePerson.missingProfileFields.length === 0;
  safePerson.accountEnabled = isPersonnelAccountEnabled(safePerson);
  safePerson.accessRole = normalizeAccountRole(safePerson.accessRole);
  safePerson.visibleSiteIds = safePerson.accessRole === "admin"
    ? []
    : normalizeVisibleSiteIds(safePerson.visibleSiteIds, []);
  safePerson.employmentStatus = isPersonnelResigned(safePerson) ? "resigned" : "active";
  if (options.includePermissions || isAdmin || isCurrentUser) {
    safePerson.permissions = permissionsForAccountRole(safePerson.accessRole, normalizePermissionsForStorage(safePerson.permissions));
  } else {
    delete safePerson.permissions;
  }
  return redactPersonnelForViewer(safePerson, {
    canViewPrivate: isAdmin || isCurrentUser,
    canViewAccount: isAdmin || isCurrentUser,
    // Identity and payroll fields are fetched one person at a time through the
    // audited administrator-only endpoint below. Never include them in lists.
    canViewSensitive: false,
  });
}

function sanitizePersonnelForResponse(personnel = [], req, options = {}) {
  return (Array.isArray(personnel) ? personnel : []).map((person) =>
    sanitizePersonnelRecordForResponse(person, req, options)
  );
}

function personnelSensitiveRevision(person = {}) {
  return createHash("sha256").update(JSON.stringify({
    personnelId: String(person?.id ?? ""),
    fields: PERSONNEL_SENSITIVE_FIELDS.map((field) => String(person?.[field] ?? "")),
    attachments: PERSONNEL_PROFILE_ATTACHMENT_FIELDS.map((field) =>
      publicPersonnelAttachmentMetadata(person?.[field])
    ),
  })).digest("hex");
}

function sanitizeStateForResponse(data = {}, req) {
  if (!data || typeof data !== "object") return data;
  const next = { ...siteVisibilityFilteredState(normalizePickupShipmentsForState(data), req?.auth?.account) };
  if (Array.isArray(data.batches)) next.batchEditLocks = batchEditLocksForResponse(data, next.batches, data._batchReceivedIds);
  delete next._batchReceivedIds;
  const sanitizedTransfers = sanitizeTransferCollectionsForAuth(next, req?.auth?.account, {
    stock: next.stock,
    bioRecords: next.bioRecords,
  });
  if (Array.isArray(next.stock)) next.stock = sanitizedTransfers.stock;
  if (Array.isArray(next.bioRecords)) next.bioRecords = sanitizedTransfers.bioRecords;
  delete next.notifications;
  // Status journals have a dedicated per-fish, site-authorized paginated reader.
  delete next.stockStatusHistory;
  // The commission journal is private. Staff receive only their own monthly aggregate.
  delete next.commissionLedgerV1;
  delete next.approvalRequests;
  delete next.personnelProfileRequests;
  delete next.personnelPrivateAttachments;
  delete next.newCustomerEvidenceAttachments;
  delete next.paymentEvidenceAttachments;
  delete next.paymentEvidenceAudits;
  delete next.retiredPersonnelUsernames;
  delete next.inventoryAdjustmentDrafts;
  delete next.shipmentCancellationAudits;
  delete next._personnelPrivateAttachmentEncryptionKid;
  if (!canViewPersonnelOperationLogs(req?.auth?.account)) delete next.operationLogs;
  next.sites = getSitesFromState(next);
  if (Array.isArray(next.personnel)) {
    next.personnel = sanitizePersonnelForResponse(next.personnel, req);
  }
  return next;
}

function sanitizePersonnelForLoginData(personnel = [], req) {
  return (Array.isArray(personnel) ? personnel : []).map((person) => {
    if (!person || typeof person !== "object") return person;
    return sanitizePersonnelRecordForResponse(person, req, { includePermissions: false });
  });
}

function createAuthToken(user, account = {}) {
  const expiresAt = Date.now() + AUTH_SESSION_TTL_MS;
  const payload = base64UrlJson({
    username: user.username,
    role: user.role,
    sessionVersion: sessionVersionForAccount(account),
    exp: expiresAt,
  });
  const signature = signAuthPayload(payload);
  return { token: `${payload}.${signature}`, expiresAt };
}

function verifyAuthToken(token) {
  const [payload, signature] = String(token ?? "").split(".");
  if (!payload || !signature) return null;
  const expected = signAuthPayload(payload);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof parsed.username !== "string" || !isAccountRole(parsed.role)) return null;
    if (typeof parsed.exp !== "number" || parsed.exp <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function bearerTokenFromRequest(req) {
  const header = String(req.headers.authorization ?? "");
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  return cookieValue(req, AUTH_COOKIE_NAME);
}

function cookieValue(req, name) {
  const rawCookie = String(req.headers.cookie ?? "");
  const prefix = `${name}=`;
  const found = rawCookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return found ? decodeURIComponent(found.slice(prefix.length)) : "";
}

function authCookieHeader(token, expiresAt) {
  const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  const parts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAge}`,
  ];
  if (process.env.AUTH_COOKIE_SECURE === "true" || process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}

function clearAuthCookieHeader() {
  const parts = [`${AUTH_COOKIE_NAME}=`, "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
  if (process.env.AUTH_COOKIE_SECURE === "true" || process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}

function authenticatedOperator(req) {
  return req.auth?.user?.username || "system";
}

function authenticatedOperatorName(req) {
  return String(req.auth?.account?.name ?? req.auth?.user?.username ?? "系统").trim() || "系统";
}

function sanitizeOperationLogsForAuth(logs = [], req) {
  const operator = authenticatedOperator(req);
  return (Array.isArray(logs) ? logs : []).map((log) =>
    log && typeof log === "object" ? { ...log, operator } : log
  );
}

function hasModulePermission(account = {}, module, action = "update") {
  if (!isPersonnelAccountEnabled(account)) return false;
  if (account?.accessRole === "admin") return true;
  if (module === "accounts") return false;
  if (!PERMISSION_MODULE_KEYS.includes(module) || !PERMISSION_ACTIONS.includes(action)) return false;
  return permissionsForAccountRole(account?.accessRole, normalizePermissionsForStorage(account?.permissions))?.[module]?.[action] === true;
}

function requireModulePermissionForAuth(req, module, action = "update") {
  if (!hasModulePermission(req.auth?.account, module, action)) {
    throw httpError(403, "当前账户没有执行该操作的权限", "PERMISSION_FORBIDDEN");
  }
}

function requireFinanceAccessForAuth(req) {
  if (["create", "update", "delete"].some((action) =>
    hasModulePermission(req.auth?.account, "finance", action)
  )) return;
  throw new Error("当前账户没有财务模块权限");
}

function requireAdminForAuth(req, errorMessage = "仅管理员可以处理库存审批") {
  if (!isPersonnelAccountEnabled(req.auth?.account) || req.auth?.account?.accessRole !== "admin") {
    throw new Error(errorMessage);
  }
}

function validateStatePatchAuthorization(req, patch = {}) {
  for (const key of Object.keys(patch || {})) {
    if (!STATE_KEY_SET.has(key)) {
      throw new Error(`不支持的状态字段：${key}`);
    }
    assertGenericStatePatchKeyAllowed(key);
    if (key === "operationLogs") throw new Error("操作日志不能通过通用状态接口修改");
    if (ADMIN_ONLY_STATE_PATCH_KEYS.has(key)) {
      requireAdminForAuth(req, key === "speciesCategories" || key === "speciesCategoryMajorMap"
        ? "仅管理员可以修改商品分类"
        : "仅管理员可以修改系统配置");
      continue;
    }
  }
}

function validateStatePatchActions(req, current = {}, next = {}, patchedKeys = []) {
  for (const key of patchedKeys) {
    const actions = statePatchActionsForKey(key, current[key], next[key]);
    if (ADMIN_ONLY_STATE_PATCH_KEYS.has(key)) continue;
    const module = STATE_PATCH_PERMISSION_MODULES[key];
    if (!module) continue;
    for (const action of actions) {
      requireModulePermissionForAuth(req, module, action);
    }
  }
}

function statePatchOperationLogs(req, current = {}, next = {}, patchedKeys = []) {
  const actionLabels = { create: "添加记录", update: "修改记录", delete: "删除记录" };
  return patchedKeys.flatMap((key) => {
    const actions = statePatchActionsForKey(key, current[key], next[key]);
    if (actions.length === 0) return [];
    const moduleLabel = STATE_PATCH_MODULE_LABELS[key] ?? "系统数据";
    const detail = key === "publicCatalogPolicy"
      ? describePublicCatalogPolicyChanges(current[key], next[key], {
        products: next.products,
        species: next.species,
        stock: next.stock,
      })
      : `已通过服务端校验保存「${moduleLabel}」变更`;
    return [createOperationLog(
      req,
      moduleLabel,
      actions.map((action) => actionLabels[action]).join("、"),
      detail
    )];
  });
}

function normalizedPersonnelText(value, label, maxLength = 120) {
  const normalized = String(value ?? "").trim();
  if (normalized.length > maxLength) throw new Error(`${label}不能超过 ${maxLength} 个字符`);
  return normalized;
}

function normalizedPersonnelDate(value, label, { allowFuture = true } = {}) {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "";
  const parsed = new Date(`${normalized}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) ||
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== normalized) {
    throw new Error(`${label}格式不正确`);
  }
  if (!allowFuture && normalized > todayInChina()) throw new Error(`${label}不能晚于今天`);
  return normalized;
}

function nextPersonnelNo(personnel = []) {
  const used = new Set((Array.isArray(personnel) ? personnel : [])
    .map((person) => String(person?.personnelNo ?? "").trim()).filter(Boolean));
  let sequence = 1;
  while (used.has(`RY-${String(sequence).padStart(4, "0")}`)) sequence += 1;
  return `RY-${String(sequence).padStart(4, "0")}`;
}

function storedPersonnelSelfProfile(person = {}) {
  const sensitive = decryptPersonnelSensitiveFields(person, personnelDataKeyring);
  return personnelSelfProfileSnapshot({ ...person, ...sensitive });
}

async function normalizePersonnelInput(input = {}, existing = null, state = {}) {
  const source = input && typeof input === "object" ? input : {};
  const id = String(source.id || existing?.id || uid("person"));
  const personnel = Array.isArray(state.personnel) ? state.personnel : [];
  const personnelNo = normalizedPersonnelText(
    source.personnelNo ?? existing?.personnelNo ?? nextPersonnelNo(personnel),
    "人员编号",
    32
  );
  // Once a personnel record exists, self-owned fields only change through the
  // approval workflow. The administrator save route remains responsible for
  // employment and account fields and cannot bypass that workflow.
  const selfProfile = existing
    ? storedPersonnelSelfProfile(existing)
    : {
        ...normalizePersonnelSelfProfile(source),
        idCardFrontAttachment: null,
        idCardBackAttachment: null,
        educationProofAttachment: null,
      };
  const name = normalizedPersonnelText(selfProfile.name, "人员姓名", 80);
  const requestedUsername = normalizedPersonnelText(source.username ?? existing?.username, "登录账号", 64);
  if (hasPersonnelAccount(existing) && !requestedUsername) throw new Error("已有登录账号不能删除，请改为停用账号");
  const username = requestedUsername;
  const hasAccount = Boolean(username);
  const resigned = isPersonnelResigned(existing);
  const accountEnabled = hasAccount && !resigned && (source.accountEnabled ?? existing?.accountEnabled ?? true) !== false;
  const accessRole = hasAccount ? normalizeAccountRole(source.accessRole ?? existing?.accessRole) : "staff";
  const sites = getSitesFromState(state);
  const inventoryOnly = isInventoryOnly(existing);
  if (inventoryOnly && accessRole !== "staff") throw new Error("仅查看库存明细的账号不能切换角色");
  const visibleSiteIds = accessRole === "admin"
    ? []
    : normalizeVisibleSiteIds(source.visibleSiteIds ?? (inventoryOnly ? existing.inventoryOnlySiteIds : existing?.visibleSiteIds), sites);
  const siteIds = normalizeVisibleSiteIds(source.siteIds ?? existing?.siteIds, sites);
  const department = normalizedPersonnelText(source.department ?? existing?.department, "部门", 80);
  const role = normalizedPersonnelText(source.role ?? existing?.role, "岗位", 80);
  const emergencyContact = normalizedPersonnelText(source.emergencyContact ?? existing?.emergencyContact, "紧急联系人", 80);
  const emergencyPhone = normalizedPersonnelText(source.emergencyPhone ?? existing?.emergencyPhone, "紧急联系电话", 32);
  const notes = normalizedPersonnelText(source.notes ?? existing?.notes, "备注", 500);
  const hireDate = normalizedPersonnelDate(source.hireDate ?? existing?.hireDate, "入职日期", { allowFuture: false });
  const normalizedSensitiveFields = normalizePersonnelSensitiveFields(selfProfile);
  const sensitiveFields = encryptPersonnelSensitiveFields(normalizedSensitiveFields, id, personnelDataKeyring);
  const plainPassword = String(source.password ?? "");
  if (!name) throw new Error("请填写人员姓名");
  if (!personnelNo) throw new Error("请填写人员编号");
  if (!department) throw new Error("请填写部门");
  if (!role) throw new Error("请填写职位 / 岗位");
  if (!hireDate) throw new Error("请填写入职日期");
  if (siteIds.length === 0) throw new Error("请至少选择一个所属工作区域");
  if (!resigned && !hasAccount) throw new Error("在职人员必须开通系统账号");
  if (plainPassword && !hasAccount) throw new Error("开通账号前请先填写登录账号");
  if (hasAccount && !String(existing?.password ?? "").trim() && !plainPassword) {
    throw new Error("首次开通账号或补全旧账号时必须设置登录密码");
  }
  if (accountEnabled && accessRole !== "admin" && visibleSiteIds.length === 0) {
    throw new Error("启用普通或财务账号时至少选择一个可见场地");
  }
  if (plainPassword && plainPassword.length < 6) throw new Error("登录密码至少 6 位");
  const sourcePermissions = normalizePermissionsForStorage(source.permissions ?? existing?.permissions);
  if (accessRole === "finance" && existing?.accessRole !== "finance" && source.permissions?.finance?.delete !== true) {
    sourcePermissions.finance.delete = false;
  }
  const usernameChanged = Boolean(existing) && String(existing?.username ?? "") !== username;
  const securityStateChanged = Boolean(existing) && (
    Boolean(plainPassword) ||
    usernameChanged ||
    isPersonnelAccountEnabled(existing) !== accountEnabled ||
    existing?.accessRole !== accessRole
  );
  return {
    id,
    personnelNo,
    name,
    username,
    password: hasAccount ? (plainPassword ? await hashPassword(plainPassword) : existing?.password) : undefined,
    sessionVersion: sessionVersionForAccount(existing) + (securityStateChanged ? 1 : 0),
    accountEnabled,
    accessRole,
    ...(inventoryOnly ? { visibleSiteIds: [], inventoryOnlySiteIds: visibleSiteIds } : { visibleSiteIds }),
    employmentStatus: resigned ? "resigned" : "active",
    resignedAt: resigned ? existing?.resignedAt : undefined,
    permissions: !hasAccount || inventoryOnly
      ? emptyPermissionsValue()
      : accessRole === "admin"
      ? fullPermissionsValue()
      : permissionsForAccountRole(accessRole, normalizePermissionsForStorage(sourcePermissions)),
    gender: selfProfile.gender,
    nativePlace: selfProfile.nativePlace,
    birthMonth: selfProfile.birthMonth,
    educationLevel: selfProfile.educationLevel,
    department,
    role,
    hireDate,
    siteIds,
    phone: selfProfile.phone,
    email: selfProfile.email,
    wechat: selfProfile.wechat,
    address: selfProfile.address,
    emergencyContact,
    emergencyPhone,
    ...sensitiveFields,
    idCardFrontAttachment: selfProfile.idCardFrontAttachment,
    idCardBackAttachment: selfProfile.idCardBackAttachment,
    educationProofAttachment: selfProfile.educationProofAttachment,
    profileRevision: Number.isSafeInteger(existing?.profileRevision) && existing.profileRevision >= 0
      ? existing.profileRevision
      : 0,
    notes,
  };
}

function normalizeCustomerInput(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const id = String(source.id || uid("customer")).trim();
  const name = String(source.name ?? "").trim();
  const addedDate = String(source.addedDate ?? todayInChina()).trim();
  if (!name) throw new Error("请输入客户名称");
  if (addedDate && addedDate > todayInChina()) throw new Error("客户添加时间不能晚于今天");
  return {
    id,
    name,
    customerType: source.customerType === "B" || source.customerType === "C" ? source.customerType : "",
    addedDate,
    phone: String(source.phone ?? "").trim(),
    wechat: String(source.wechat ?? "").trim(),
    douyin: String(source.douyin ?? "").trim(),
    source: String(source.source ?? "").trim(),
    address: String(source.address ?? "").trim(),
    notes: String(source.notes ?? "").trim(),
  };
}

// Check the actual merged patch. A stale copy of an untouched field is safe
// because applyObjectDiff already kept the current value in that case.
function assertCustomerProfileBaseline(current, base, merged) {
  const currentById = mapRecordsById(current);
  const baseById = mapRecordsById(base);
  for (const next of merged) {
    const previous = currentById.get(getObjectId(next));
    if (!previous) continue;
    const original = baseById.get(getObjectId(next));
    if (PROFILE_FIELDS.some(key => (previous[key] ?? "") !== (next[key] ?? "") &&
        (!original || (original[key] ?? "") !== (previous[key] ?? "")))) {
      throw httpError(409, "客户资料已变化，请刷新后重新编辑", "CUSTOMER_PROFILE_CONFLICT");
    }
  }
}

async function persistMiniProfile(client, customerId, index, changes) {
  const extra = {};
  // Phone and WeChat are part of the management system's approved
  // new-customer snapshot. Use its existing reconciliation rules, without
  // editing the approval, historical orders or membership/points records.
  if (Object.hasOwn(changes, "phone") || Object.hasOwn(changes, "wechat")) {
    const { rows: [state] } = await client.query(`
      SELECT data->'customers' AS customers, data->'orders' AS orders, data->'shipments' AS shipments, data->'personnel' AS personnel,
             data->'notifications' AS notifications, data->'commissionLedgerV1' AS "commissionLedgerV1"
      FROM app_state WHERE id = $1 AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(data->'orders') o
        WHERE o->>'customerId' = $2 AND o#>>'{newCustomerApproval,status}' = 'approved'
      )`, [stateId, customerId]);
    if (state) {
      const customers = state.customers.slice();
      customers[index] = { ...customers[index], ...changes };
      const result = await commissionStateForMutation(client, state, { ...state, customers });
      extra.commissionLedgerV1 = result.commissionLedgerV1;
    }
  }
  const log = { id: uid("log"), time: new Date().toISOString(), operator: "小程序会员",
    module: "客户管理", action: "修改记录", detail: "会员通过小程序修改了个人资料" };
  // Merge only the submitted fields into this one locked JSON record. The
  // app_state trigger advances the same revision consumed by staff clients.
  const saved = await client.query(`
    UPDATE app_state SET data = jsonb_set(
      jsonb_set(data, ARRAY['customers', $2::text], (data->'customers'->$2::int) || $3::jsonb, false),
      '{operationLogs}', (
        SELECT jsonb_agg(value ORDER BY ordinality) FROM (
          SELECT value, ordinality FROM jsonb_array_elements($4::jsonb || COALESCE(data->'operationLogs', '[]'::jsonb))
          WITH ORDINALITY LIMIT ${MAX_OPERATION_LOGS}
        ) AS entries
      ), true
    ) || $5::jsonb, updated_at = clock_timestamp()
    WHERE id = $1 AND data->'customers'->$2::int->>'id' = $6`,
  [stateId, index, JSON.stringify(changes), JSON.stringify([log]), JSON.stringify(extra), customerId]);
  if (saved.rowCount !== 1) throw new MembershipError(409, "客户资料已变化，请刷新后重新编辑");
}

function newCustomerDetailForAccount(state, order, account, membership) {
  return newCustomerApprovalDetail(state, order, account, {
    membership,
    canUpdateOrder: hasModulePermission(account, "orders", "update"),
    canCreateCustomer: hasModulePermission(account, "customers", "create"),
  });
}

function requireNewCustomerManagement(req, state, order) {
  requireModulePermissionForAuth(req, "orders", "update");
  const blocked = newCustomerCustomerManagementBlock(state, order, req.auth.account);
  if (blocked) throw httpError(["pending", "approved"].includes(order.newCustomerApproval?.status) ? 409 : 403,
    blocked, "NEW_CUSTOMER_CUSTOMER_BLOCKED");
}

function safeNewCustomerRecord(customer) {
  return Object.fromEntries(["id", "name", "phone", "wechat", "douyin"].map((key) => [key, String(customer?.[key] ?? "").trim()]));
}

function linkedCustomerMutationRecord(customer) {
  // Complete customer-model fields for a store merge; never spread unknown properties.
  return Object.fromEntries(["id", "name", "phone", "wechat", "douyin", "customerType", "addedDate", "source", "address", "notes"]
    .map((key) => [key, String(customer?.[key] ?? "")]));
}

function countAdmins(personnel = [], excludeId = "") {
  return (Array.isArray(personnel) ? personnel : [])
    .filter((person) =>
      String(person?.id ?? "") !== String(excludeId) &&
      person?.accessRole === "admin" &&
      isPersonnelAccountEnabled(person)
    )
    .length;
}

function activeAdminRecipients(state = {}) {
  return (Array.isArray(state.personnel) ? state.personnel : [])
    .filter((person) =>
      person?.accessRole === "admin" &&
      isPersonnelAccountEnabled(person)
    )
    .map((person) => ({
      username: String(person.username).trim(),
      name: String(person.name ?? person.username).trim(),
    }));
}

function personnelHasBusinessHistory(state = {}, person = {}) {
  const references = new Set([
    String(person?.id ?? "").trim(),
    String(person?.name ?? "").trim(),
    String(person?.username ?? "").trim(),
  ].filter(Boolean));
  const matches = (value) => references.has(String(value ?? "").trim());
  const collections = [
    [state.orders, ["contactPersonnelId", "contactPerson"]],
    [state.logs, ["personnelId", "operator"]],
    [state.waterQualityRecords, ["personnelId", "operator"]],
    [state.checks, ["personnelId", "operator"]],
    [state.lossRecords, ["personnelId", "operator"]],
    [state.bioRecords, ["personnelId", "operator"]],
    [state.inventoryAdjustmentDrafts, ["personnelId", "createdBy", "createdByName"]],
    [state.personnelProfileRequests, ["personnelId", "requesterUsername"]],
    [state.operationLogs, ["personnelId", "operator"]],
  ];
  return collections.some(([items, fields]) =>
    (Array.isArray(items) ? items : []).some((item) => fields.some((field) => matches(item?.[field])))
  );
}

function normalizeOrderContactPersonnel(state = {}, body = {}, currentOrder = null) {
  const personnelId = String(body.contactPersonnelId ?? currentOrder?.contactPersonnelId ?? "").trim();
  const reference = String(body.contactPerson ?? currentOrder?.contactPerson ?? "").trim();
  const resolved = resolveActivePersonnelReference(state.personnel, { personnelId, reference });
  if (resolved.status === "matched" && resolved.person) {
    return {
      contactPersonnelId: String(resolved.person.id ?? "").trim(),
      contactPerson: String(resolved.person.name ?? "").trim(),
    };
  }

  const historicalId = String(currentOrder?.contactPersonnelId ?? "").trim();
  const historicalReference = String(currentOrder?.contactPerson ?? "").trim();
  const unchangedHistoricalReference = Boolean(currentOrder) &&
    personnelId === historicalId && reference === historicalReference;
  if (unchangedHistoricalReference) {
    return {
      ...(historicalId ? { contactPersonnelId: historicalId } : {}),
      contactPerson: historicalReference,
    };
  }

  if (resolved.status === "ambiguous") throw new Error("订单负责人存在重名，请重新选择具体人员");
  if (resolved.status === "invalid-id") throw new Error("订单负责人不存在、已离职或人员 ID 已失效");
  if (resolved.status === "not-found") throw new Error("订单负责人必须是在职人员");
  throw new Error("请选择订单负责人");
}

function createOperationLog(req, module, action, detail) {
  return {
    id: uid("log"),
    time: new Date().toISOString(),
    operator: authenticatedOperator(req),
    module,
    action,
    detail,
  };
}

function activePersonnelForReference(state = {}, value = "") {
  const reference = String(value ?? "").trim();
  if (!reference) return null;
  return (Array.isArray(state.personnel) ? state.personnel : []).find((person) =>
    !isPersonnelResigned(person) &&
    (String(person?.name ?? "").trim() === reference || String(person?.username ?? "").trim() === reference)
  ) ?? null;
}

function currentStationNotifications(state = {}) {
  return Array.isArray(state.notifications) ? state.notifications : [];
}

function currentPersonnelProfileRequests(state = {}) {
  return Array.isArray(state.personnelProfileRequests) ? state.personnelProfileRequests : [];
}

function currentPersonnelPrivateAttachments(state = {}) {
  return Array.isArray(state.personnelPrivateAttachments) ? state.personnelPrivateAttachments : [];
}

function personnelAttachmentExpiry(reference = {}, nowMs = Date.now()) {
  const status = String(reference?.status ?? "");
  if (!["draft", "rejected"].includes(status)) return "";
  const existing = Date.parse(String(reference?.expiresAt ?? ""));
  if (Number.isFinite(existing)) return new Date(existing).toISOString();
  const base = Date.parse(String(reference?.updatedAt ?? reference?.createdAt ?? ""));
  const retentionMs = status === "rejected"
    ? PERSONNEL_ATTACHMENT_REJECTED_RETENTION_MS
    : PERSONNEL_ATTACHMENT_DRAFT_RETENTION_MS;
  return new Date((Number.isFinite(base) ? base : nowMs) + retentionMs).toISOString();
}

function normalizePersonnelAttachmentLifecycle(reference = {}, now = new Date()) {
  const nowMs = now.getTime();
  const status = String(reference?.status ?? "");
  if (!["draft", "rejected"].includes(status)) return reference;
  const expiresAt = personnelAttachmentExpiry(reference, nowMs);
  if (Date.parse(expiresAt) <= nowMs) {
    return {
      ...reference,
      status: "expired",
      expiresAt,
      expiredAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
  }
  return String(reference?.expiresAt ?? "") === expiresAt
    ? reference
    : { ...reference, expiresAt };
}

function retireReplaceablePersonnelAttachmentDrafts(
  references = [],
  { personnelId = "", kind = "", replacementId = "", now = new Date() } = {}
) {
  return (Array.isArray(references) ? references : []).map((rawReference) => {
    const reference = normalizePersonnelAttachmentLifecycle(rawReference, now);
    if (String(reference?.personnelId ?? "") !== String(personnelId) ||
        String(reference?.kind ?? "") !== String(kind) ||
        String(reference?.id ?? "") === String(replacementId) ||
        !["draft", "rejected"].includes(String(reference?.status ?? "")) ||
        String(reference?.profileRequestId ?? "") && reference.status === "pending") {
      return reference;
    }
    return {
      ...reference,
      status: "superseded",
      supersededAt: now.toISOString(),
      replacedByAttachmentId: String(replacementId ?? ""),
      updatedAt: now.toISOString(),
    };
  });
}

function terminalPersonnelAttachmentIds(before = [], after = []) {
  const beforeById = new Map((Array.isArray(before) ? before : [])
    .map((reference) => [String(reference?.id ?? ""), String(reference?.status ?? "")])
    .filter(([id]) => id));
  const terminal = new Set(["expired", "retired", "superseded", "orphaned"]);
  return (Array.isArray(after) ? after : [])
    .filter((reference) => terminal.has(String(reference?.status ?? "")) &&
      !terminal.has(beforeById.get(String(reference?.id ?? ""))))
    .map((reference) => String(reference?.id ?? ""))
    .filter(Boolean);
}

async function removePersonnelAttachmentFiles(attachmentIds = []) {
  await Promise.all([...new Set(attachmentIds.map((id) => String(id ?? "")).filter(Boolean))]
    .map((attachmentId) => rm(privatePersonnelAttachmentPath(uploadDir, attachmentId), { force: true })
      .catch((error) => console.warn("Failed to delete retired personnel attachment", diagnosticCode(error)))));
}

function profileRevisionForPersonnel(person = {}) {
  const value = Number(person?.profileRevision ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function activeAdministratorRecipients(personnel = []) {
  return (Array.isArray(personnel) ? personnel : [])
    .filter((person) => person?.accessRole === "admin" && isPersonnelAccountEnabled(person))
    .map((person) => ({
      personnelId: String(person?.id ?? ""),
      username: String(person?.username ?? "").trim(),
      name: String(person?.name ?? person?.username ?? "").trim(),
    }))
    .filter((person) => person.personnelId && person.username);
}

function ensurePendingPersonnelProfileApprovalFanout(
  notifications = [],
  requests = [],
  personnel = []
) {
  let nextNotifications = Array.isArray(notifications) ? notifications : [];
  const activeAdministrators = activeAdministratorRecipients(personnel);
  for (const request of Array.isArray(requests) ? requests : []) {
    if (request?.status !== "pending") continue;
    const subjectId = String(request?.personnelId ?? "");
    const subject = (Array.isArray(personnel) ? personnel : [])
      .find((person) => String(person?.id ?? "") === subjectId);
    const otherAdministrators = activeAdministrators
      .filter((recipient) => recipient.personnelId !== subjectId);
    const selfAdministrator = activeAdministrators
      .filter((recipient) => recipient.personnelId === subjectId);
    const recipients = otherAdministrators.length > 0
      ? otherAdministrators
      : selfAdministrator;
    if (recipients.length === 0) continue;
    const ensured = ensurePersonnelProfileApprovalNotifications(nextNotifications, {
      profileRequestId: String(request?.id ?? ""),
      notificationIds: recipients.map(() => uid("notice")),
      requesterNotificationId: uid("notice"),
      recipients,
      requester: {
        username: String(subject?.username ?? request?.requesterUsername ?? ""),
        name: String(subject?.name ?? request?.requesterName ?? ""),
      },
      createdAt: String(request?.createdAt ?? new Date().toISOString()),
      createdBy: String(request?.requesterUsername ?? subject?.username ?? ""),
      createdByName: String(request?.requesterName ?? subject?.name ?? ""),
      changedFieldCount: Array.isArray(request?.changedFields) ? request.changedFields.length : 0,
    });
    nextNotifications = ensured.notifications;
  }
  return nextNotifications;
}

function personnelForAuthenticatedAccount(state = {}, req) {
  const personnelId = String(req?.auth?.account?.id ?? "").trim();
  if (!personnelId) throw new Error("当前系统账号未绑定人员档案");
  const person = (Array.isArray(state.personnel) ? state.personnel : [])
    .find((item) => String(item?.id ?? "") === personnelId);
  if (!person || !isPersonnelAccountEnabled(person)) throw new Error("当前人员档案不存在、已离职或账号已停用");
  return person;
}

function publicPersonnelAttachmentMetadata(reference) {
  if (!reference) return null;
  return sanitizePersonnelAttachmentMetadata(reference, reference?.kind);
}

function personnelProfileRequestSummary(request = {}) {
  if (!request || typeof request !== "object") return null;
  return {
    id: String(request.id ?? ""),
    status: String(request.status ?? ""),
    changedFields: Array.isArray(request.changedFields) ? [...request.changedFields] : [],
    createdAt: String(request.createdAt ?? ""),
    resolvedAt: String(request.resolvedAt ?? ""),
    resolvedBy: String(request.resolvedBy ?? ""),
    resolutionNote: String(request.resolutionNote ?? ""),
    baseProfileRevision: Number(request.baseProfileRevision ?? 0),
  };
}

function findPersonnelAttachmentReference(state = {}, attachmentId = "") {
  const id = String(attachmentId ?? "").trim();
  if (!id) return null;
  return currentPersonnelPrivateAttachments(state)
    .find((reference) => String(reference?.id ?? "") === id) ?? null;
}

function resolveSelfProfileAttachment(state = {}, person = {}, field, suppliedValue) {
  const expectedKind = attachmentKindForPersonnelProfileField(field);
  const attachmentId = String(suppliedValue?.id ?? "").trim();
  if (!attachmentId) return null;
  const storedReference = findPersonnelAttachmentReference(state, attachmentId);
  if (!storedReference) throw new Error("人员资料附件不存在或已失效，请重新上传");
  const reference = normalizePersonnelAttachmentLifecycle(storedReference);
  if (String(reference.personnelId ?? "") !== String(person.id ?? "") || reference.kind !== expectedKind) {
    throw new Error("人员资料附件不属于当前人员或类型不匹配");
  }
  const currentAttachmentId = String(person?.[field]?.id ?? "");
  const isCurrentApprovedAttachment = reference.status === "approved" && attachmentId === currentAttachmentId;
  const isOwnedDraft = ["draft", "rejected"].includes(reference.status) &&
    String(reference.uploadedByPersonnelId ?? "") === String(person.id ?? "");
  if (!isCurrentApprovedAttachment && !isOwnedDraft) {
    throw new Error("人员资料附件当前不可用于新的资料申请");
  }
  return publicPersonnelAttachmentMetadata(reference);
}

function normalizeSubmittedSelfProfile(state = {}, person = {}, input = {}) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const allowed = new Set(PERSONNEL_SELF_PROFILE_FIELDS);
  const unsupported = Object.keys(source).filter((field) => !allowed.has(field));
  if (unsupported.length > 0) throw new Error(`本人资料申请包含不允许修改的字段：${unsupported.join("、")}`);
  const withCanonicalAttachments = { ...source };
  for (const field of PERSONNEL_PROFILE_ATTACHMENT_FIELDS) {
    withCanonicalAttachments[field] = resolveSelfProfileAttachment(state, person, field, source[field]);
  }
  const normalized = normalizePersonnelSelfProfile(withCanonicalAttachments, { requireComplete: true });
  // Keep the existing dedicated validators as a second, shared boundary for
  // identity and payroll values used by administrator saves.
  Object.assign(normalized, normalizePersonnelSensitiveFields(normalized));
  assertPersonnelSelfProfileComplete(normalized);
  return normalized;
}

function updateProfileAttachmentRequestStatuses(
  references = [],
  profile = {},
  requestId = "",
  status = "pending",
  now = new Date()
) {
  const ids = new Set(PERSONNEL_PROFILE_ATTACHMENT_FIELDS
    .map((field) => String(profile?.[field]?.id ?? ""))
    .filter(Boolean));
  return (Array.isArray(references) ? references : []).map((rawReference) => {
    const reference = normalizePersonnelAttachmentLifecycle(rawReference, now);
    if (!ids.has(String(reference?.id ?? ""))) return reference;
    if (status === "pending" && reference?.status === "approved") return reference;
    if (status !== "pending" && String(reference?.profileRequestId ?? "") !== String(requestId ?? "")) return reference;
    const { expiresAt: _expiresAt, expiredAt: _expiredAt, ...retained } = reference;
    return {
      ...retained,
      status,
      profileRequestId: String(requestId ?? ""),
      ...(status === "rejected" ? {
        expiresAt: new Date(now.getTime() + PERSONNEL_ATTACHMENT_REJECTED_RETENTION_MS).toISOString(),
      } : {}),
      updatedAt: now.toISOString(),
    };
  });
}

function finalizeApprovedProfileAttachments(
  references = [],
  beforeProfile = {},
  afterProfile = {},
  requestId = "",
  now = new Date()
) {
  const approved = updateProfileAttachmentRequestStatuses(references, afterProfile, requestId, "approved", now);
  const replacements = new Map(PERSONNEL_PROFILE_ATTACHMENT_FIELDS.flatMap((field) => {
    const beforeId = String(beforeProfile?.[field]?.id ?? "");
    const afterId = String(afterProfile?.[field]?.id ?? "");
    return beforeId && beforeId !== afterId ? [[beforeId, afterId]] : [];
  }));
  return approved.map((reference) => {
    const replacementId = replacements.get(String(reference?.id ?? ""));
    if (!replacementId || reference?.status !== "approved") return reference;
    return {
      ...reference,
      status: "superseded",
      supersededAt: now.toISOString(),
      replacedByAttachmentId: replacementId,
      updatedAt: now.toISOString(),
    };
  });
}

function selfProfileResponseForPersonnel(state = {}, person = {}) {
  const profile = storedPersonnelSelfProfile(person);
  const pending = currentPersonnelProfileRequests(state)
    .filter((request) => request?.status === "pending" && String(request?.personnelId ?? "") === String(person?.id ?? ""))
    .sort((left, right) => String(right?.createdAt ?? "").localeCompare(String(left?.createdAt ?? "")))[0] ?? null;
  const latest = currentPersonnelProfileRequests(state)
    .filter((request) => String(request?.personnelId ?? "") === String(person?.id ?? ""))
    .sort((left, right) => String(right?.createdAt ?? "").localeCompare(String(left?.createdAt ?? "")))[0] ?? null;
  const editableRequest = pending ?? (!pending && latest?.status === "rejected" ? latest : null);
  const draftProfile = editableRequest
    ? decryptPersonnelProfileProposalFields(editableRequest.proposedProfile, person.id, personnelDataKeyring)
    : null;
  const fullRecordForCompleteness = { ...person, ...profile };
  const missingProfileFields = missingPersonnelRecordFields(fullRecordForCompleteness);
  const employment = {
    department: String(person?.department ?? ""),
    role: String(person?.role ?? ""),
    hireDate: String(person?.hireDate ?? ""),
    siteIds: Array.isArray(person?.siteIds) ? [...person.siteIds] : [],
  };
  const account = {
    personnelId: String(person?.id ?? ""),
    username: String(person?.username ?? ""),
    accountEnabled: isPersonnelAccountEnabled(person),
    accessRole: normalizeAccountRole(person?.accessRole),
  };
  const profileComplete = missingProfileFields.length === 0;
  return {
    profile: {
      ...profile,
      personnelNo: String(person?.personnelNo ?? ""),
      employment,
      account,
      profileRevision: profileRevisionForPersonnel(person),
      profileComplete,
      missingFields: missingProfileFields,
      missingProfileFields,
    },
    employment,
    account,
    profileRevision: profileRevisionForPersonnel(person),
    profileComplete,
    missingProfileFields,
    missingSelfProfileFields: missingPersonnelProfileFields(profile),
    pendingRequest: personnelProfileRequestSummary(pending),
    latestRequest: personnelProfileRequestSummary(latest),
    draftProfile,
  };
}

const STATION_NOTIFICATION_LIST_FIELDS = Object.freeze([
  "id", "type", "status", "resolution", "title", "message", "createdAt", "createdBy", "createdByName",
  "updatedAt", "readAt", "recipientUsername", "recipientName", "orderId", "orderNo", "siteId", "stockItemId",
  "requiredOutstandingAmount", "creditSaleRequestId", "approvalRequestId", "approvalAction", "notificationRole",
  "profileRequestId", "ownerAssignmentRequestId", "resolvedAt", "resolvedBy", "resolvedByName", "resolutionNote",
]);

function stationNotificationListRecord(notification = {}) {
  return Object.fromEntries(STATION_NOTIFICATION_LIST_FIELDS
    .filter((field) => Object.prototype.hasOwnProperty.call(notification, field))
    .map((field) => [field, notification[field]]));
}

const stationNotificationStateProjection = `jsonb_build_object(
  'notifications', COALESCE(data->'notifications', '[]'::jsonb),
  'approvalRequests', COALESCE(data->'approvalRequests', '[]'::jsonb),
  'personnelProfileRequests', COALESCE(data->'personnelProfileRequests', '[]'::jsonb),
  'orders', COALESCE(data->'orders', '[]'::jsonb),
  'personnel', COALESCE(data->'personnel', '[]'::jsonb),
  'customers', COALESCE(data->'customers', '[]'::jsonb),
  'sites', COALESCE(data->'sites', '[]'::jsonb)
)`;

async function readStationNotificationState(queryable = pool, { forUpdate = false } = {}) {
  if (detachedHistory) {
    const fields = ["notifications", "approvalRequests", "personnelProfileRequests", "orders", "personnel", "customers", "sites"];
    const { rows } = await queryable.query(
      `SELECT fields.* ${stateProjection(fields)}${forUpdate ? " FOR UPDATE OF app_state" : ""}`, [stateId]);
    return rows[0] ?? {};
  }
  const lockClause = forUpdate ? " FOR UPDATE" : "";
  const { rows } = await queryable.query(
    `SELECT ${stationNotificationStateProjection} AS data FROM app_state WHERE id = $1${lockClause}`,
    [stateId]
  );
  return rows[0]?.data ?? {};
}

function visibleOrdersForNotificationAuth(state = {}, account = {}) {
  const orders = Array.isArray(state.orders) ? state.orders : [];
  if (!account || account.accessRole === "admin") return orders;
  const sites = getSitesFromState(state);
  const visibleSiteIds = visibleSiteIdsForAccount(account, state);
  if (visibleSiteIds.length >= sites.length) return orders;
  return orders.filter((order) => matchesAnyVisibleSite(order, visibleSiteIds));
}

function stationNotificationVisibilityContext(state = {}, req) {
  const accounts = (Array.isArray(state.personnel) ? state.personnel : []).filter(person =>
    person?.id === req.auth?.account?.id && person?.username === req.auth?.user?.username);
  const account = accounts.length === 1 ? accounts[0] : null;
  const visibleOrderIds = new Set(account && isPersonnelAccountEnabled(account)
    ? visibleOrdersForNotificationAuth(state, account).map(order => String(order?.id ?? "")) : []);
  return { account, visibleOrderIds };
}

function stationNotificationVisibleForAuth(state = {}, req, notification = {}, context) {
  if (isCustomerApproval(notification) || notification.type === REST_NOTICE) {
    const { account } = context ?? stationNotificationVisibilityContext(state, req);
    return canReadApproval(notification, account);
  }
  const financeTask = isFinanceReviewNotification(notification);
  if (notification.type !== "sold_fish_condition" && !financeTask) return true;
  // Old reviewer assignments remain in the audit trail, but current role/site
  // access controls list, detail, unread count and marking read consistently.
  const { account, visibleOrderIds } = context ?? stationNotificationVisibilityContext(state, req);
  return (!financeTask || receivesFinanceReviewNotifications(account)) && visibleOrderIds.has(String(notification.orderId ?? ""));
}

function stationNotificationForAuth(state = {}, req, notification = {}, options = {}) {
  const safeNotification = stationNotificationListRecord(notification);
  if (isCustomerApproval(notification) || notification.type === REST_NOTICE) {
    return { ...safeNotification, canApprove: notification.status === "pending" &&
      notification.notificationRole === "approver" && req.auth?.account?.accessRole === "admin" };
  }
  const includeStockDetails = options.includeStockDetails === true;
  if (notification?.type === "order_owner_assignment") {
    const order = visibleOrdersForNotificationAuth(state, req.auth?.account)
      .find((item) => String(item?.id ?? "") === String(notification?.orderId ?? ""));
    const detail = order ? orderOwnerAssignmentDetail(state, order, req.auth.account, { canUpdateOrder: orderPermissionAllowedForAccount }) : null;
    const matchesRequest = order?.ownerAssignment?.requestId === notification.ownerAssignmentRequestId;
    const obsolete = !order || !matchesRequest || order.ownerAssignment?.status !== "pending" || Boolean(detail?.blockedReason);
    return { ...safeNotification, ...(notification.status === "pending" && obsolete ? {
      status: "completed", resolution: order?.ownerAssignment?.status === "pending" ? "order_closed" : order?.ownerAssignment?.status || "order_unavailable",
      title: `订单 ${notification.orderNo || ""} 负责人转交已关闭`,
    } : {}), canApprove: !obsolete && detail?.canAccept === true,
    ...(includeStockDetails && detail && matchesRequest ? { ownerAssignmentReview: detail } : {}) };
  }
  if (notification?.type === "new_customer_approval") {
    if (!includeStockDetails && (notification.notificationRole !== "approver" || notification.status !== "pending")) {
      return { ...safeNotification, canApprove: false };
    }
    const order = visibleOrdersForNotificationAuth(state, req.auth?.account)
      .find((item) => String(item?.id ?? "") === String(notification?.orderId ?? ""));
    const detail = order ? newCustomerDetailForAccount(state, order, req.auth?.account, options.orderMembership) : null;
    const matchesRequest = order?.newCustomerApproval?.requestId === notification.approvalRequestId;
    return { ...safeNotification, canApprove: notification.notificationRole === "approver" &&
      notification.status === "pending" && matchesRequest && detail?.canApprove === true,
      ...(includeStockDetails && detail ? { newCustomerReview: detail } : {}) };
  }
  if (notification?.type === "credit_sale_confirmation") {
    const ordersById = options.ordersById instanceof Map
      ? options.ordersById
      : new Map(visibleOrdersForNotificationAuth(state, req.auth?.account)
        .map((item) => [String(item?.id ?? ""), item]));
    const order = ordersById.get(String(notification?.orderId ?? ""));
    return {
      ...safeNotification,
      canApprove: notification?.status === "pending" &&
        Boolean(order) &&
        canApproveCreditSale(state.personnel, order, String(req.auth?.user?.username ?? "")),
    };
  }
  if (notification?.type === "stock_approval") {
    const approvalRequestsById = options.approvalRequestsById instanceof Map
      ? options.approvalRequestsById
      : new Map(currentApprovalRequests(state)
        .map((request) => [String(request?.id ?? ""), request])
        .filter(([id]) => id));
    const approvalRequest = approvalRequestsById.get(String(notification?.approvalRequestId ?? ""));
    return {
      ...safeNotification,
      canApprove: notification?.notificationRole !== "requester" &&
        notification?.status === "pending" &&
        approvalRequest?.status === "pending" &&
        req.auth?.account?.accessRole === "admin",
      ...(includeStockDetails ? { stockDetails: stockApprovalDetailsForRequest(state, approvalRequest) } : {}),
    };
  }
  if (notification?.type === "personnel_profile_approval") {
    const profileRequestsById = options.profileRequestsById instanceof Map
      ? options.profileRequestsById
      : new Map(currentPersonnelProfileRequests(state)
        .map((request) => [String(request?.id ?? ""), request])
        .filter(([id]) => id));
    const profileRequest = profileRequestsById.get(String(notification?.profileRequestId ?? ""));
    const requesterIsSubject = String(req.auth?.account?.id ?? "") &&
      String(req.auth?.account?.id ?? "") === String(profileRequest?.personnelId ?? "");
    const otherActiveAdministrators = requesterIsSubject
      ? activeAdministratorRecipients(state.personnel)
        .filter((recipient) => recipient.personnelId !== String(profileRequest?.personnelId ?? ""))
      : [];
    const soleAdministratorSelfReview = requesterIsSubject &&
      otherActiveAdministrators.length === 0 &&
      activeAdministratorRecipients(state.personnel)
        .some((recipient) => recipient.personnelId === String(profileRequest?.personnelId ?? ""));
    const canApprove = (notification?.notificationRole === "approver" ||
        (notification?.notificationRole === "requester" && soleAdministratorSelfReview)) &&
      notification?.status === "pending" &&
      profileRequest?.status === "pending" &&
      req.auth?.account?.accessRole === "admin" &&
      isPersonnelAccountEnabled(req.auth?.account) &&
      (!requesterIsSubject || otherActiveAdministrators.length === 0);
    let profileChanges;
    const requesterCanViewOwnChanges = notification?.notificationRole === "requester" &&
      String(notification?.recipientUsername ?? "") === String(req.auth?.user?.username ?? "") &&
      requesterIsSubject;
    if (options.includeProfileDetails === true &&
        (req.auth?.account?.accessRole === "admin" || requesterCanViewOwnChanges) &&
        profileRequest) {
      const before = decryptPersonnelProfileProposalFields(
        profileRequest.beforeProfile,
        profileRequest.personnelId,
        personnelDataKeyring
      );
      const after = decryptPersonnelProfileProposalFields(
        profileRequest.proposedProfile,
        profileRequest.personnelId,
        personnelDataKeyring
      );
      profileChanges = personnelProfileChangeDetails(before, after, profileRequest.changedFields);
    }
    return {
      ...safeNotification,
      canApprove,
      ...(profileChanges ? { profileChanges } : {}),
    };
  }
  return safeNotification;
}

function stationNotificationPayloadForAuth(state = {}, req, requestedLimit = 100, options = {}) {
  const username = String(req.auth?.user?.username ?? "").trim();
  const notificationVisibility = stationNotificationVisibilityContext(state, req);
  const allNotifications = notificationsForRecipient(currentStationNotifications(state), username)
    .filter(notification => stationNotificationVisibleForAuth(state, req, notification, notificationVisibility));
  const counts = { totalCount: allNotifications.length, unreadCount: allNotifications.filter(item => !item?.readAt).length };
  if (options.countOnly) return counts;
  const limit = Math.min(500, Math.max(1, Number(requestedLimit) || 100));
  const ordersById = new Map(visibleOrdersForNotificationAuth(state, req.auth?.account)
    .map((order) => [String(order?.id ?? ""), order]));
  const approvalRequestsById = new Map(currentApprovalRequests(state)
    .map((request) => [String(request?.id ?? ""), request])
    .filter(([id]) => id));
  const profileRequestsById = new Map(currentPersonnelProfileRequests(state)
    .map((request) => [String(request?.id ?? ""), request])
    .filter(([id]) => id));
  const notifications = allNotifications.slice(0, limit)
    .map((notification) => stationNotificationForAuth(state, req, notification, {
      ...options,
      ordersById,
      approvalRequestsById,
      profileRequestsById,
    }));
  return { notifications, ...counts };
}

function pendingCreditSaleRecipients(state = {}, orderId = "") {
  return currentStationNotifications(state)
    .filter((notification) =>
      notification?.type === "credit_sale_confirmation" &&
      notification?.status === "pending" &&
      String(notification?.orderId ?? "") === String(orderId ?? "")
    )
    .map((notification) => String(notification?.recipientUsername ?? "").trim())
    .filter((username, index, all) => username && all.indexOf(username) === index);
}

function ensureOrderCreditSaleNotifications(
  state = {},
  order = {},
  gate = {},
  createdBy = "system",
  recipients = creditSaleEligibleApprovers(state.personnel, order)
) {
  const creditSaleRequestId = uid("credit");
  return ensureCreditSaleNotifications(currentStationNotifications(state), {
    creditSaleRequestId,
    notificationIds: recipients.map(() => uid("notice")),
    orderId: String(order?.id ?? ""),
    orderNo: String(order?.orderNo ?? ""),
    siteId: normalizeSiteId(order?.siteId),
    recipients,
    requiredOutstandingAmount: gate.outstandingAmount,
    createdAt: new Date().toISOString(),
    createdBy,
    createdByName: activePersonnelForReference(state, createdBy)?.name ?? createdBy,
  });
}

async function commitShipmentPaymentBlock(client, req, state = {}, order = {}, gate = {}) {
  const operator = authenticatedOperator(req);
  const eligibleApprovers = creditSaleEligibleApprovers(state.personnel, order);
  const selectedApproverUsernames = pendingCreditSaleRecipients(state, order?.id);
  const requesterIsOrderOwner = isCreditSaleOrderOwner(state.personnel, order, operator);
  await client.query("COMMIT");
  return {
    orderId: String(order?.id ?? ""),
    orderNo: String(order?.orderNo ?? ""),
    outstandingAmount: Number(gate.outstandingAmount ?? 0),
    eligibleApprovers,
    selectedApproverUsernames,
    requesterIsOrderOwner,
    error: eligibleApprovers.length > 0
      ? requesterIsOrderOwner
        ? `订单尚有 ¥${Number(gate.outstandingAmount ?? 0).toFixed(2)} 未经财务核销；你是订单负责人，确认申请后将自动通过赊销`
        : `订单尚有 ¥${Number(gate.outstandingAmount ?? 0).toFixed(2)} 未经财务核销，请选择管理员或订单负责人发起赊销审批；任一被选审批人同意后可继续发货`
      : "当前没有可处理赊销审批的在职管理员或订单负责人，请先维护人员账号",
  };
}

function approveCreditSaleInState(
  req,
  state = {},
  currentOrder = {},
  gate = {},
  { pendingNotification = null, note = "", autoApproved = false } = {}
) {
  const orders = Array.isArray(state.orders) ? state.orders : [];
  const notifications = currentStationNotifications(state);
  const operator = authenticatedOperator(req);
  const operatorName = String(req.auth?.account?.name ?? operator);
  const approver = creditSaleEligibleApprovers(state.personnel, currentOrder)
    .find((recipient) => recipient.username === operator);
  if (!approver) throw new Error("只有管理员或该订单的负责人可以审批赊销");

  const approvedAmount = Math.max(
    Number(gate.outstandingAmount ?? 0),
    Number(pendingNotification?.requiredOutstandingAmount ?? 0)
  );
  const confirmedAt = new Date().toISOString();
  const notificationRequestId = String(pendingNotification?.creditSaleRequestId ?? "");
  const creditSaleRequestId = notificationRequestId || uid("credit");
  const requestNotifications = notificationRequestId
    ? notifications.filter((notification) =>
        notification?.type === "credit_sale_confirmation" &&
        notification?.status === "pending" &&
        String(notification?.orderId ?? "") === String(currentOrder?.id ?? "") &&
        String(notification?.creditSaleRequestId ?? "") === notificationRequestId
      )
    : [];
  const approvalNote = String(note ?? "").trim() || (autoApproved ? "订单负责人本人申请，系统自动通过" : "");
  const approverUsernames = requestNotifications.length > 0
    ? requestNotifications
        .map((notification) => String(notification?.recipientUsername ?? "").trim())
        .filter((username, index, all) => username && all.indexOf(username) === index)
    : [operator];
  const nextOrder = {
    ...currentOrder,
    creditSaleApproval: {
      amount: Number(approvedAmount.toFixed(2)),
      confirmedAt,
      confirmedBy: operator,
      confirmedByName: operatorName,
      note: approvalNote,
      requestId: creditSaleRequestId,
      requestedBy: String(pendingNotification?.createdBy ?? operator),
      requestedByName: String(pendingNotification?.createdByName ?? operatorName),
      approverUsernames,
    },
  };
  const nextOrders = orders.map((order) =>
    String(order?.id ?? "") === String(currentOrder?.id ?? "") ? nextOrder : order
  );
  const resolved = resolveCreditSaleNotifications(
    notifications,
    currentOrder?.id,
    "credit_confirmed",
    operator,
    confirmedAt,
    operatorName,
    approvalNote,
    notificationRequestId
  );
  const approverRole = approver.isOrderOwner ? "订单负责人" : "管理员";
  const operationLog = createOperationLog(
    req,
    "订单管理",
    autoApproved ? "自动通过赊销" : "确认赊销",
    autoApproved
      ? `订单「${currentOrder.orderNo}」由订单负责人 ${operatorName} 申请并自动通过赊销 ¥${approvedAmount.toFixed(2)}`
      : `订单「${currentOrder.orderNo}」由${approverRole} ${operatorName} 同意赊销 ¥${approvedAmount.toFixed(2)}${approvalNote ? `，备注：${approvalNote}` : ""}`
  );
  return {
    nextOrder,
    nextOrders,
    creditSaleRequestId,
    operationLog,
    nextState: {
      ...state,
      orders: nextOrders,
      notifications: resolved.notifications,
      operationLogs: pushOperationLog(state.operationLogs, operationLog),
    },
  };
}

async function readAuthAccounts() {
  const { rows } = await pool.query("SELECT data -> 'personnel' AS personnel FROM app_state WHERE id = $1", [stateId]);
  const personnel = Array.isArray(rows[0]?.personnel) ? rows[0].personnel : [];
  if (personnel.length > 0) return personnel;
  return process.env.NODE_ENV === "production" ? [] : BOOTSTRAP_AUTH_ACCOUNTS;
}

async function rehashStoredPasswordIfNeeded(username, plainPassword) {
  const upgraded = await hashPassword(plainPassword);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { state, save } = await lockPersonnelEdit(client, stateId, { audit: false });
    const personnel = Array.isArray(state.personnel) ? state.personnel : [];
    const targetIndex = personnel.findIndex((person) => String(person?.username ?? "") === String(username ?? ""));
    if (targetIndex < 0 || !passwordNeedsRehash(personnel[targetIndex]?.password) ||
        !constantTimeStringEqual(personnel[targetIndex]?.password, plainPassword)) {
      await client.query("ROLLBACK");
      return;
    }
    const nextPersonnel = personnel.map((person, index) =>
      index === targetIndex ? { ...person, password: upgraded } : person
    );
    await save({ ...state, personnel: nextPersonnel });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function rehashPlaintextPersonnelPasswords() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { state, save } = await lockPersonnelEdit(client, stateId, { audit: false });
    const personnel = Array.isArray(state.personnel) ? state.personnel : [];
    let rehashedCount = 0;
    const nextPersonnel = [...personnel];
    for (const [index, person] of personnel.entries()) {
      if (!person || typeof person !== "object" || !person.password || !passwordNeedsRehash(person.password)) {
        continue;
      }
      rehashedCount += 1;
      nextPersonnel[index] = { ...person, password: await hashPassword(person.password) };
    }
    if (rehashedCount > 0) {
      await save({ ...state, personnel: nextPersonnel });
    }
    await client.query("COMMIT");
    if (rehashedCount > 0) {
      console.log(`Rehashed ${rehashedCount} plaintext personnel password(s)`);
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function authenticateApiRequest(req) {
  const payload = verifyAuthToken(bearerTokenFromRequest(req));
  if (!payload) return null;
  const accounts = await readAuthAccounts();
  const matching = accounts.filter((person) => String(person?.username ?? "") === payload.username);
  const account = matching.length === 1 ? matching[0] : null;
  const user = account ? publicUserFromAccount(account) : null;
  if (!user || user.role !== payload.role ||
      sessionVersionForAccount(account) !== sessionVersionForAccount(payload)) return null;
  return { user, account };
}

function isPublicApiRoute(req, url) {
  if (req.method === "OPTIONS") return true;
  if (url.pathname === "/api/health" && req.method === "GET") return true;
  if (url.pathname === "/api/version" && req.method === "GET") return true;
  if (url.pathname === "/api/public/catalog" && req.method === "GET") return true;
  if (url.pathname === "/api/public/bio-records" && req.method === "GET") return true;
  if (url.pathname === "/api/public/media/cos" && ["GET", "HEAD"].includes(req.method)) return true;
  if (url.pathname === "/api/public/media/video-derivative" && ["GET", "HEAD"].includes(req.method)) return true;
  if (url.pathname === "/api/auth/login" && req.method === "POST") return true;
  if (url.pathname === "/api/auth/logout" && req.method === "POST") return true;
  if (url.pathname === "/api/assistant/feishu/events" && req.method === "POST") return true;
  return false;
}

function aiReady() {
  return Boolean(aiConfig.apiKey && aiConfig.model);
}

function feishuWebhookReady() {
  return Boolean(feishuConfig.webhookUrl);
}

function feishuAppReady() {
  return Boolean(feishuConfig.appId && feishuConfig.appSecret);
}

function clampText(value, maxLength = 1800) {
  const text = String(value ?? "").trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1)}…`;
}

function addUniqueWeatherCandidate(candidates, value) {
  const candidate = String(value ?? "")
    .replace(/[()（）【】\[\]{}<>《》]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
}

function stripChineseProvince(value) {
  return String(value ?? "").replace(/^.*?(?:省|自治区|特别行政区)/, "").trim();
}

function stripChinesePlaceSuffix(value) {
  return String(value ?? "").replace(/(?:市|自治州|地区|盟|县|区)$/u, "").trim();
}

function weatherSearchCandidates(address) {
  const clean = String(address ?? "")
    .replace(/\d{6,}/g, " ")
    .replace(/[，,。；;、\n\r\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const candidates = [];
  if (!clean) return candidates;

  for (const match of [...clean.matchAll(/([\u4e00-\u9fa5]{2,24}?(?:市|自治州|地区|盟))/gu)].reverse()) {
    const place = stripChineseProvince(match[1]);
    addUniqueWeatherCandidate(candidates, place);
    addUniqueWeatherCandidate(candidates, stripChinesePlaceSuffix(place));
  }
  const municipality = clean.match(/(北京|上海|天津|重庆)市?/u);
  if (municipality) addUniqueWeatherCandidate(candidates, municipality[1]);
  for (const match of [...clean.matchAll(/([\u4e00-\u9fa5]{2,18}?(?:县|区))/gu)].reverse()) {
    const place = stripChineseProvince(match[1]);
    addUniqueWeatherCandidate(candidates, place);
    addUniqueWeatherCandidate(candidates, stripChinesePlaceSuffix(place));
  }

  addUniqueWeatherCandidate(candidates, stripChineseProvince(clean));
  addUniqueWeatherCandidate(candidates, clean);
  return candidates.slice(0, 8);
}

function weatherCodeLabel(code) {
  const normalized = Number(code);
  if (normalized === 0) return "晴";
  if (normalized === 1) return "大部晴";
  if (normalized === 2) return "多云";
  if (normalized === 3) return "阴";
  if (normalized === 45 || normalized === 48) return "雾";
  if ([51, 53, 55].includes(normalized)) return "毛毛雨";
  if ([56, 57].includes(normalized)) return "冻毛毛雨";
  if ([61, 63, 65].includes(normalized)) return "雨";
  if ([66, 67].includes(normalized)) return "冻雨";
  if ([71, 73, 75].includes(normalized)) return "雪";
  if (normalized === 77) return "雪粒";
  if ([80, 81, 82].includes(normalized)) return "阵雨";
  if ([85, 86].includes(normalized)) return "阵雪";
  if (normalized === 95) return "雷阵雨";
  if ([96, 99].includes(normalized)) return "雷阵雨伴冰雹";
  return "天气未知";
}

async function fetchJsonWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${clampText(raw, 240)}`);
    }
    return raw ? JSON.parse(raw) : {};
  } finally {
    clearTimeout(timeout);
  }
}

async function geocodeWeatherLocation(address) {
  let lastError = null;
  for (const candidate of weatherSearchCandidates(address)) {
    try {
      const params = new URLSearchParams({
        name: candidate,
        count: "5",
        language: "zh",
        format: "json",
      });
      const result = await fetchJsonWithTimeout(`${weatherForecastConfig.geocodingBaseUrl}?${params}`, weatherForecastConfig.timeoutMs);
      const locations = Array.isArray(result?.results) ? result.results : [];
      const location = locations.find((item) => String(item?.country_code ?? "").toUpperCase() === "CN") ?? locations[0];
      if (location?.latitude != null && location?.longitude != null) return location;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  throw new Error("无法识别发货目的地");
}

function locationDisplayName(location) {
  const parts = [
    location?.name,
    location?.admin2,
    location?.admin1,
    location?.country,
  ].map((part) => String(part ?? "").trim()).filter(Boolean);
  return [...new Set(parts)].join(" / ");
}

async function weatherForecastForAddress(address) {
  const normalizedAddress = String(address ?? "").replace(/\s+/g, " ").trim();
  if (!normalizedAddress) throw new Error("发货目的地不能为空");
  const cached = weatherForecastCache.get(normalizedAddress);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const location = await geocodeWeatherLocation(normalizedAddress);
  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    forecast_days: "4",
    timezone: "auto",
  });
  const result = await fetchJsonWithTimeout(`${weatherForecastConfig.forecastBaseUrl}?${params}`, weatherForecastConfig.timeoutMs);
  const daily = result?.daily ?? {};
  const dates = Array.isArray(daily.time) ? daily.time : [];
  const today = todayInChina();
  const days = dates.map((date, index) => ({
    date: String(date ?? ""),
    weather: weatherCodeLabel(daily.weather_code?.[index]),
    tempMax: Number(daily.temperature_2m_max?.[index]),
    tempMin: Number(daily.temperature_2m_min?.[index]),
    precipitationProbabilityMax: Number(daily.precipitation_probability_max?.[index]),
  })).filter((day) => day.date);
  const futureDays = days.filter((day) => day.date > today).slice(0, 2);
  const forecast = (futureDays.length >= 2 ? futureDays : days.slice(0, 2)).map((day) => ({
    ...day,
    tempMax: Number.isFinite(day.tempMax) ? day.tempMax : undefined,
    tempMin: Number.isFinite(day.tempMin) ? day.tempMin : undefined,
    precipitationProbabilityMax: Number.isFinite(day.precipitationProbabilityMax) ? day.precipitationProbabilityMax : undefined,
  }));
  if (forecast.length === 0) throw new Error("未获取到未来两天天气");

  const value = {
    address: normalizedAddress,
    locationName: locationDisplayName(location),
    latitude: location.latitude,
    longitude: location.longitude,
    forecast,
    source: "Open-Meteo",
  };
  weatherForecastCache.set(normalizedAddress, {
    expiresAt: Date.now() + weatherForecastConfig.cacheTtlMs,
    value,
  });
  return value;
}

function indexById(items = []) {
  return new Map((Array.isArray(items) ? items : [])
    .map((item) => [String(item?.id ?? ""), item])
    .filter(([id]) => id));
}

function subTankIndex(state = {}) {
  const entries = [];
  for (const group of Array.isArray(state.tankGroups) ? state.tankGroups : []) {
    for (const tank of Array.isArray(group?.subTanks) ? group.subTanks : []) {
      const id = String(tank?.id ?? "");
      if (!id) continue;
      entries.push([id, {
        tankGroupId: String(group?.id ?? ""),
        tankGroupName: String(group?.name ?? ""),
        subTankId: id,
        subTankName: String(tank?.name ?? ""),
        location: String(group?.location ?? ""),
        siteId: normalizeSiteId(group?.siteId),
      }]);
    }
  }
  return new Map(entries);
}

function orderAmount(order = {}, shipments = []) {
  return {
    due: calcAmountDueForOrder(order, shipments),
    paid: calcAmountPaidForOrder(order),
    balance: getOrderFinancialStateForOrder(order, shipments),
  };
}

function buildAssistantSnapshot(state = {}, options = {}) {
  const siteId = normalizeSiteScope(options.siteId ?? ALL_SITE_ID);
  const scopedState = siteFilteredState(state, siteId);
  const maxRows = Math.max(20, Math.min(200, Number(options.maxRows ?? aiConfig.maxContextRows)));
  const productsById = indexById(scopedState.products);
  const speciesById = indexById(scopedState.species);
  const batchesById = indexById(scopedState.batches);
  const customersById = indexById(scopedState.customers);
  const tanksById = subTankIndex(scopedState);
  const shippedIds = shippedOutStockIds(scopedState);
  const summary = buildDashboardSummary(state, { siteId, financeDays: DEFAULT_FINANCE_DAYS });
  const sites = getSitesFromState(state);
  const siteName = siteId === ALL_SITE_ID
    ? "全部场地"
    : sites.find((site) => site.id === siteId)?.name ?? siteId;

  const stockRows = (Array.isArray(scopedState.stock) ? scopedState.stock : [])
    .filter((item) => isPhysicallyInTank(item, shippedIds))
    .slice(0, maxRows)
    .map((item) => {
      const product = productsById.get(String(item?.productId ?? ""));
      const species = product ? speciesById.get(String(product?.speciesId ?? "")) : null;
      const tank = tanksById.get(String(item?.subTankId ?? ""));
      const batch = batchesById.get(String(item?.batchId ?? ""));
      return {
        code: String(item?.code ?? ""),
        product: String(product?.name ?? item?.productId ?? ""),
        species: String(species?.name ?? ""),
        tank: tank ? `${tank.tankGroupName}/${tank.subTankName}` : String(item?.subTankId ?? ""),
        status: item?.status ?? "healthy",
        sold: Boolean(item?.sold),
        inDate: String(item?.inDate ?? ""),
        batchNo: String(batch?.batchNo ?? ""),
        notes: clampText(item?.notes ?? "", 120),
      };
    });

  const orderRows = (Array.isArray(scopedState.orders) ? scopedState.orders : [])
    .slice()
    .sort((a, b) => String(b?.date ?? b?.createdAt ?? "").localeCompare(String(a?.date ?? a?.createdAt ?? "")))
    .slice(0, maxRows)
    .map((order) => {
      const customer = customersById.get(String(order?.customerId ?? ""));
      const amount = orderAmount(order, Array.isArray(scopedState.shipments) ? scopedState.shipments : []);
      return {
        orderNo: String(order?.orderNo ?? ""),
        date: String(order?.date ?? ""),
        plannedShipDate: String(order?.plannedShipDate ?? ""),
        customer: String(customer?.name ?? order?.customerId ?? ""),
        status: String(order?.status ?? ""),
        itemCount: Array.isArray(order?.items) ? order.items.length : 0,
        due: amount.due,
        paid: amount.paid,
        balance: amount.balance,
        notes: clampText(order?.notes ?? "", 120),
      };
    });

  const shipmentRows = (Array.isArray(scopedState.shipments) ? scopedState.shipments : [])
    .slice()
    .sort((a, b) => String(b?.shipDate ?? b?.createdAt ?? "").localeCompare(String(a?.shipDate ?? a?.createdAt ?? "")))
    .slice(0, maxRows)
    .map((shipment) => {
      const order = (Array.isArray(scopedState.orders) ? scopedState.orders : [])
        .find((item) => String(item?.id ?? "") === String(shipment?.orderId ?? ""));
      return {
        orderNo: String(order?.orderNo ?? shipment?.orderId ?? ""),
        shipDate: String(shipment?.shipDate ?? shipment?.outboundDate ?? ""),
        carrier: String(shipment?.carrier ?? ""),
        trackingNo: String(shipment?.trackingNo ?? ""),
        status: String(shipment?.status ?? ""),
        itemCount: Array.isArray(shipment?.itemStockIds) ? shipment.itemStockIds.length : 0,
      };
    });

  const dailyRows = (Array.isArray(scopedState.logs) ? scopedState.logs : [])
    .slice()
    .sort((a, b) => String(b?.date ?? "").localeCompare(String(a?.date ?? "")))
    .slice(0, Math.min(maxRows, 40))
    .map((log) => {
      const tank = tanksById.get(String(log?.subTankId ?? "")) ||
        (Array.isArray(scopedState.tankGroups) ? scopedState.tankGroups : [])
          .find((group) => String(group?.id ?? "") === String(log?.tankGroupId ?? ""));
      return {
        date: String(log?.date ?? ""),
        tank: tank?.tankGroupName ? `${tank.tankGroupName}/${tank.subTankName}` : String(tank?.name ?? log?.tankGroupId ?? log?.subTankId ?? ""),
        action: String(log?.action ?? ""),
        operator: String(log?.operator ?? ""),
        notes: clampText(log?.notes ?? "", 120),
      };
    });

  const lossRows = buildLossRows(scopedState, productsById, speciesById)
    .slice()
    .sort((a, b) => String(b?.date ?? "").localeCompare(String(a?.date ?? "")))
    .slice(0, Math.min(maxRows, 40))
    .map((row) => ({
      date: row.date,
      product: String(row.product?.name ?? ""),
      species: String(row.species?.name ?? ""),
      reason: clampText(row.record?.reason ?? row.stockItem?.lossReason ?? "", 120),
      estimatedValue: row.estimatedValue,
    }));

  return {
    generatedAt: new Date().toISOString(),
    siteId,
    siteName,
    dashboard: {
      today: summary.today,
      todayReceived: summary.todayReceived,
      todayUnshippedRefund: summary.todayUnshippedRefund,
      todayShippedDamage: summary.todayShippedDamage,
      todayRefunded: summary.todayUnshippedRefund,
      todayShippedOut: summary.todayShippedOut,
      inFishStock: summary.inFishStock,
      inTankNormal: summary.inTankNormal,
      inTankSold: summary.inTankSold,
      inTankSick: summary.inTankSick,
      tankGroupCount: summary.tankGroupCount,
      subTankCount: summary.subTankCount,
      activeOrders: summary.activeOrders,
      pendingShipments: summary.pendingShipments,
      totalRevenue: summary.totalRevenue,
    },
    rows: {
      stock: stockRows,
      orders: orderRows,
      shipments: shipmentRows,
      recentDailyLogs: dailyRows,
      recentLosses: lossRows,
    },
    rowLimits: {
      maxRows,
      stockTotal: Array.isArray(scopedState.stock) ? scopedState.stock.length : 0,
      ordersTotal: Array.isArray(scopedState.orders) ? scopedState.orders.length : 0,
      shipmentsTotal: Array.isArray(scopedState.shipments) ? scopedState.shipments.length : 0,
    },
  };
}

function getSitesFromState(state = {}) {
  const merged = DEFAULT_SITES.map((site) => ({ ...site }));
  const sites = Array.isArray(state.sites) ? state.sites : [];
  sites.forEach((site) => {
    const id = normalizeSiteId(site?.id);
    const name = String(site?.name ?? site?.id ?? "").trim() || id;
    if (!merged.some((item) => item.id === id)) {
      merged.push({ id, name });
    }
  });
  return merged.filter((site) => site.id && site.name);
}

function assistantSystemPrompt(source = "web") {
  return [
    "你是鱼房管理系统里的 AI 助手，只能基于用户提供的业务数据快照回答。",
    "回答使用中文，简洁、可执行，必要时列出订单号、缸位、日期或数量。",
    "不要编造数据；数据快照里没有的信息要明确说当前系统未提供。",
    "你不能直接修改库存、订单、客户或人员数据；涉及操作时给出建议步骤。",
    source === "feishu" ? "回复来自飞书机器人，适合短消息阅读。" : "回复来自系统内助手，可适当分点说明。",
  ].join("\n");
}

function assistantFallbackAnswer(message, snapshot) {
  return [
    "AI 服务尚未配置。请在后端环境变量里设置 AI_API_KEY（或 OPENAI_API_KEY）和 AI_MODEL 后重试。",
    "",
    `当前${snapshot.siteName}摘要：在缸鱼 ${snapshot.dashboard.inFishStock} 条，病鱼 ${snapshot.dashboard.inTankSick} 条，进行中订单 ${snapshot.dashboard.activeOrders} 单，待处理发货 ${snapshot.dashboard.pendingShipments} 单。`,
    message ? `你刚才的问题是：「${clampText(message, 120)}」。` : "",
  ].filter(Boolean).join("\n");
}

async function answerAssistantQuestion({ message, state, siteId = ALL_SITE_ID, source = "web" }) {
  const question = clampText(message, 2000);
  const snapshot = buildAssistantSnapshot(state, { siteId });
  if (!question) throw new Error("请输入要询问 AI 助手的问题");
  if (!aiReady()) {
    return {
      answer: assistantFallbackAnswer(question, snapshot),
      aiConfigured: false,
      model: null,
      snapshot,
    };
  }

  const payload = {
    model: aiConfig.model,
    temperature: aiConfig.temperature,
    messages: [
      { role: "system", content: assistantSystemPrompt(source) },
      {
        role: "user",
        content: [
          "业务数据快照如下：",
          JSON.stringify(snapshot, null, 2),
          "",
          `用户问题：${question}`,
        ].join("\n"),
      },
    ],
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), aiConfig.timeoutMs);
  try {
    const response = await fetch(`${aiConfig.apiBaseUrl}${aiConfig.chatPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aiConfig.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`AI request failed: HTTP ${response.status} ${clampText(raw, 500)}`);
    }
    const result = raw ? JSON.parse(raw) : {};
    const answer = String(result?.choices?.[0]?.message?.content ?? "").trim();
    if (!answer) throw new Error("AI response did not include an answer");
    return {
      answer,
      aiConfigured: true,
      model: aiConfig.model,
      usage: result?.usage ?? null,
      snapshot,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function feishuWebhookSign(timestamp) {
  const stringToSign = `${timestamp}\n${feishuConfig.webhookSecret}`;
  return createHmac("sha256", feishuConfig.webhookSecret)
    .update(stringToSign)
    .digest("base64");
}

async function sendFeishuWebhookText(text) {
  if (!feishuWebhookReady()) {
    return { ok: false, error: "FEISHU_WEBHOOK_URL is not configured" };
  }
  const body = {
    msg_type: "text",
    content: { text: clampText(text, 3900) },
  };
  if (feishuConfig.webhookSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    body.timestamp = timestamp;
    body.sign = feishuWebhookSign(timestamp);
  }
  const response = await fetch(feishuConfig.webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || (result.code !== undefined && result.code !== 0)) {
    return {
      ok: false,
      error: result.msg || result.message || `Feishu webhook failed: HTTP ${response.status}`,
    };
  }
  return { ok: true };
}

async function getFeishuTenantAccessToken() {
  if (!feishuAppReady()) throw new Error("FEISHU_APP_ID and FEISHU_APP_SECRET are not configured");
  if (feishuTenantTokenCache.token && feishuTenantTokenCache.expiresAt > Date.now() + 60_000) {
    return feishuTenantTokenCache.token;
  }
  const response = await fetch(`${feishuConfig.openApiBaseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      app_id: feishuConfig.appId,
      app_secret: feishuConfig.appSecret,
    }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.code !== 0 || !result.tenant_access_token) {
    throw new Error(result.msg || result.message || `Failed to fetch Feishu tenant_access_token: HTTP ${response.status}`);
  }
  feishuTenantTokenCache = {
    token: result.tenant_access_token,
    expiresAt: Date.now() + Math.max(60, Number(result.expire ?? 7200) - 120) * 1000,
  };
  return feishuTenantTokenCache.token;
}

async function replyFeishuMessage(messageId, text) {
  const token = await getFeishuTenantAccessToken();
  const response = await fetch(`${feishuConfig.openApiBaseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      msg_type: "text",
      content: JSON.stringify({ text: clampText(text, 3900) }),
    }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.code !== 0) {
    throw new Error(result.msg || result.message || `Failed to reply Feishu message: HTTP ${response.status}`);
  }
  return result;
}

function verifyFeishuEventToken(payload = {}) {
  if (!feishuConfig.verificationToken) return false;
  const token = payload?.header?.token ?? payload?.token ?? payload?.event?.token ?? "";
  return token === feishuConfig.verificationToken;
}

function feishuChallenge(payload = {}) {
  if (payload?.type === "url_verification" && payload?.challenge) return String(payload.challenge);
  if (payload?.header?.event_type === "url_verification" && payload?.challenge) return String(payload.challenge);
  if (payload?.challenge && !payload?.event?.message) return String(payload.challenge);
  return "";
}

function parseJsonText(value) {
  if (value && typeof value === "object") return value;
  try {
    return JSON.parse(String(value ?? "{}"));
  } catch {
    return {};
  }
}

function extractFeishuTextEvent(payload = {}) {
  const event = payload?.event ?? {};
  const message = event?.message ?? {};
  const messageId = String(message?.message_id ?? event?.message_id ?? "");
  const messageType = String(message?.message_type ?? message?.msg_type ?? "");
  if (messageType && messageType !== "text") return { messageId, text: "", ignoredReason: "non-text message" };
  const content = parseJsonText(message?.content ?? event?.content);
  const rawText = String(content?.text ?? content?.content ?? "");
  const text = rawText
    .replace(/<at\s+[^>]*>.*?<\/at>/gi, "")
    .replace(/@_user_\d+/g, "")
    .trim();
  return { messageId, text, ignoredReason: text ? "" : "empty text" };
}

function assistantPublicConfig() {
  return {
    aiConfigured: aiReady(),
    aiModel: aiReady() ? aiConfig.model : null,
    feishuWebhookConfigured: feishuWebhookReady(),
    feishuAppConfigured: feishuAppReady(),
    feishuEventPath: "/api/assistant/feishu/events",
    defaultFeishuSiteId: feishuConfig.defaultSiteId,
  };
}

function activeStockCountForSubTank(state, subTankId) {
  const shippedIds = shippedOutStockIds(state);
  return (Array.isArray(state.stock) ? state.stock : [])
    .filter((item) => item?.subTankId === subTankId && isPhysicallyInTank(item, shippedIds))
    .length;
}

function activeStockCountForSubTanks(state, subTankIds) {
  const idSet = new Set(subTankIds);
  const shippedIds = shippedOutStockIds(state);
  return (Array.isArray(state.stock) ? state.stock : [])
    .filter((item) => idSet.has(item?.subTankId) && isPhysicallyInTank(item, shippedIds))
    .length;
}

function inTransitSourceReferenceCount(state, subTankIds) {
  const idSet = new Set((Array.isArray(subTankIds) ? subTankIds : [subTankIds])
    .map((value) => String(value ?? "").trim())
    .filter(Boolean));
  return (Array.isArray(state.stock) ? state.stock : [])
    .filter((item) => isStockInTransfer(item) && idSet.has(String(item?.tankTransfer?.fromSubTankId ?? "").trim()))
    .length;
}

function normalizeTankGroup(group, existingSubTanks = [], existingGroup = null) {
  const normalized = {
    id: String(group?.id || uid("group")),
    siteId: normalizeSiteId(group?.siteId),
    name: String(group?.name ?? "").trim(),
    location: String(group?.location ?? "").trim(),
    waterQualityParameterIds: Array.isArray(group?.waterQualityParameterIds)
      ? [...new Set(group.waterQualityParameterIds.map(String).filter(Boolean))]
      : undefined,
    subTanks: existingSubTanks,
    ...(existingGroup?.legacyRoomId ? { legacyRoomId: existingGroup.legacyRoomId, legacyRoomName: existingGroup.legacyRoomName ?? "" } : {}),
  };
  if (group?.rows !== undefined) normalized.rows = Number(group.rows);
  if (group?.cols !== undefined) normalized.cols = Number(group.cols);
  if (!normalized.name) throw new Error("Tank group name is required");
  return normalized;
}

function normalizeSubTank(subTank) {
  const normalized = {
    id: String(subTank?.id || uid("tank")),
    name: String(subTank?.name ?? "").trim(),
  };
  if (subTank?.row !== undefined) normalized.row = Number(subTank.row);
  if (subTank?.col !== undefined) normalized.col = Number(subTank.col);
  if (!normalized.name) throw new Error("Sub tank name is required");
  return normalized;
}

function validateTankGroupTopology(tankGroups = []) {
  const groupIds = new Set();
  const subTankIds = new Set();
  for (const group of Array.isArray(tankGroups) ? tankGroups : []) {
    const groupId = String(group?.id ?? "").trim();
    if (!groupId || groupIds.has(groupId)) {
      throw httpError(409, "缸组编号缺失或重复，请先修复缸组数据", "TANK_GROUP_ID_NOT_UNIQUE");
    }
    groupIds.add(groupId);
    for (const subTank of Array.isArray(group?.subTanks) ? group.subTanks : []) {
      const subTankId = String(subTank?.id ?? "").trim();
      if (!subTankId || subTankIds.has(subTankId)) {
        throw httpError(409, "子缸编号缺失或跨缸组重复，请先修复缸位数据", "SUB_TANK_ID_NOT_UNIQUE");
      }
      subTankIds.add(subTankId);
    }
  }
  return true;
}

function pushOperationLog(operationLogs, operationLog) {
  return [operationLog, ...(Array.isArray(operationLogs) ? operationLogs : [])].slice(0, MAX_OPERATION_LOGS);
}

function normalizeStockItem(item) {
  const requestedId = String(item?.id ?? "").trim();
  const normalized = {
    ...item,
    id: requestedId || uid("stock"),
    siteId: normalizeSiteId(item.siteId),
    productId: String(item.productId ?? "").trim(),
    batchId: String(item.batchId ?? "").trim(),
    subTankId: String(item.subTankId ?? "").trim(),
    status: ["healthy", "feeding", "sick"].includes(item.status) ? item.status : "healthy",
    inDate: String(item.inDate ?? "").trim(),
    basePrice: Number(item.basePrice ?? 0),
    commissionRate: 0,
    code: String(item.code ?? "").trim(),
    notes: String(item.notes ?? "").trim(),
    lossDate: String(item.lossDate ?? "").trim(),
    lossReason: String(item.lossReason ?? "").trim(),
    lossProof: Array.isArray(item.lossProof) ? item.lossProof : [],
  };
  if (!normalized.productId || !normalized.batchId || !normalized.subTankId || !normalized.inDate) {
    throw new Error("Stock item productId, batchId, subTankId and inDate are required");
  }
  if (!(normalized.basePrice > 0) && !(normalized.procurementSource && normalized.priceMode === "product" && normalized.basePrice === 0)) {
    throw new Error("Stock item basePrice must be greater than 0");
  }
  return normalized;
}

function preserveServerOwnedTankTransfer(item = {}, existing = null) {
  if (!existing || Object.prototype.hasOwnProperty.call(item, "tankTransfer")) return item;
  if (!Object.prototype.hasOwnProperty.call(existing, "tankTransfer")) return item;
  return { ...item, tankTransfer: existing.tankTransfer };
}

function applyStockMutationToState(state = {}, change = {}, operator = "system", options = {}) {
  const stock = Array.isArray(state.stock) ? state.stock : [];
  const operationLogs = Array.isArray(state.operationLogs) ? state.operationLogs : [];
  const mergedStockIds = new Set((Array.isArray(state.shipmentCancellationAudits) ? state.shipmentCancellationAudits : [])
    .flatMap((audit) => Array.isArray(audit?.items) ? audit.items : [])
    .map((item) => String(item?.duplicateStockItemId ?? "").trim()).filter(Boolean));
  if ((Array.isArray(change?.upsert) ? change.upsert : []).some((item) => mergedStockIds.has(String(item?.id ?? "").trim()))) {
    throw httpError(409, "这条补录记录已经核对合并，不能重新创建，请刷新库存后重试", "STOCK_MERGED_RECORD_RETIRED");
  }
  const pricingExistingById = new Map(stock.map((item) => [String(item?.id ?? "").trim(), item]));
  const pricingProductById = new Map((Array.isArray(state.products) ? state.products : []).map((item) => [String(item?.id ?? "").trim(), item]));
  // A reviewed restoration can clear an inventory-only loss/sold flag. Actual
  // order and shipment occupancy still protects its price in the proposed state.
  const proposedPricingItems = new Map((Array.isArray(change?.upsert) ? change.upsert : [])
    .map((item) => [String(item?.id ?? "").trim(), item]));
  const pricingProtectedIds = stockPricingProtectedIds({ ...state,
    stock: stock.map((item) => proposedPricingItems.get(String(item?.id ?? "").trim()) ?? item),
  });
  let upsertItems = (Array.isArray(change?.upsert) ? change.upsert : []).map((item) => {
    const stockId = String(item?.id ?? "").trim();
    const existing = pricingExistingById.get(stockId);
    const protectedItem = preserveServerOwnedOffTankTreatment(preserveLegacyStockCondition(preserveReceivingStockIdentity(preserveServerOwnedTankTransfer(item, existing), existing), existing), existing);
    return normalizeStockItem(normalizeStockPricing(
      protectedItem,
      pricingProductById.get(String(item?.productId ?? "").trim()),
      {
        existing,
        previousProduct: pricingProductById.get(String(existing?.productId ?? "").trim()),
        protected: pricingProtectedIds.has(stockId),
      },
    ));
  });
  const deleteIds = (Array.isArray(change?.deleteIds) ? change.deleteIds : [])
    .map((id) => String(id ?? "").trim());
  if (upsertItems.length === 0 && deleteIds.length === 0) throw new Error("No stock changes provided");
  validateStockMutationRelationships(state, { upsert: upsertItems, deleteIds }, {
    visibleSiteIds: options.visibleSiteIds,
  });
  const entryExistingById = new Map(stock.map((item) => [String(item?.id ?? "").trim(), item]));
  const entryRecordedAt = new Date().toISOString();
  upsertItems = upsertItems.map((item) => preserveStockEntrySnapshot({
    item,
    existing: entryExistingById.get(item.id),
    tankGroups: state.tankGroups,
    sites: getSitesFromState(state),
    operator,
    recordedAt: entryRecordedAt,
  }));

  const upsertIds = upsertItems.map((item) => item.id);
  if (new Set(upsertIds).size !== upsertIds.length) throw new Error("入库记录编号重复，请刷新后重试");
  const deleteIdSet = new Set(deleteIds);
  const existingIds = new Set(stock.map((item) => String(item?.id ?? "").trim()).filter(Boolean));
  const existingDeleteIds = new Set(
    stock
      .map((item) => String(item?.id ?? "").trim())
      .filter((id) => id && deleteIdSet.has(id))
  );
  if (deleteIdSet.size > 0 && existingDeleteIds.size !== deleteIdSet.size) {
    throw new Error("部分库存记录已不存在，请刷新后重试");
  }

  const batches = Array.isArray(state.batches) ? state.batches : [];
  const batchById = new Map(batches.map((batch) => [String(batch?.id ?? ""), batch]));
  for (const item of upsertItems) {
    if (!batchById.has(item.batchId)) throw new Error("采购批次不存在，请刷新后重试");
  }

  const shipments = Array.isArray(state.shipments) ? state.shipments : [];
  const blockingShipment = shipments.find((shipment) =>
    shipmentBlocksInventory(shipment) &&
    (Array.isArray(shipment?.itemStockIds) ? shipment.itemStockIds : [])
      .some((id) => existingDeleteIds.has(String(id ?? "")))
  );
  if (blockingShipment) throw new Error("所选库存已出库或发货，不能删除");

  const orders = Array.isArray(state.orders) ? state.orders : [];
  const protectedOrder = orders.find((order) =>
    !["cancelled", "pending", "confirmed"].includes(String(order?.status ?? "")) &&
    (Array.isArray(order?.items) ? order.items : []).some((item) =>
      orderItemKeepsInventory(item) && existingDeleteIds.has(String(item?.stockItemId ?? ""))
    )
  );
  if (protectedOrder) {
    throw new Error(`库存已进入订单「${protectedOrder.orderNo || protectedOrder.id}」的完成或异常流程，不能删除`);
  }

  const removedAt = new Date().toISOString();
  const stockById = new Map(stock.map((item) => [String(item?.id ?? "").trim(), item]));
  const affectedOrderIds = new Set();
  const nextOrders = orders.map((order) => {
    if (!["pending", "confirmed"].includes(String(order?.status ?? ""))) return order;
    let changed = false;
    const items = (Array.isArray(order.items) ? order.items : []).map((item) => {
      if (!orderItemKeepsInventory(item) || !existingDeleteIds.has(String(item?.stockItemId ?? ""))) {
        return item;
      }
      changed = true;
      const fishCode = String(item?.fishCode ?? stockById.get(String(item?.stockItemId ?? ""))?.code ?? "").trim();
      return {
        ...item,
        ...(fishCode ? { fishCode } : {}),
        inventoryRemovedAt: removedAt,
        inventoryRemovedBy: operator,
      };
    });
    if (!changed) return order;
    affectedOrderIds.add(String(order.id ?? ""));
    return { ...order, items };
  });
  const nextShipments = shipments.map((shipment) => {
    if (shipment?.status !== "preparing") return shipment;
    const currentItemIds = Array.isArray(shipment?.itemStockIds) ? shipment.itemStockIds : [];
    const itemStockIds = currentItemIds.filter((id) => !existingDeleteIds.has(String(id ?? "")));
    if (itemStockIds.length === currentItemIds.length) return shipment;
    return {
      ...shipment,
      itemStockIds,
      damageItemStockIds: Array.isArray(shipment?.damageItemStockIds)
        ? shipment.damageItemStockIds.filter((id) => !existingDeleteIds.has(String(id ?? "")))
        : shipment.damageItemStockIds,
    };
  });
  const orderUpdates = nextOrders.filter((order) => affectedOrderIds.has(String(order?.id ?? "")));
  const shipmentUpdates = nextShipments.filter((shipment, index) =>
    stableJson(shipment) !== stableJson(shipments[index])
  );
  const upsertById = new Map(upsertItems.map((item) => [item.id, item]));
  const changedStock = stock
    .filter((item) => !deleteIdSet.has(String(item?.id ?? "").trim()))
    .map((item) => upsertById.get(String(item?.id ?? "").trim()) ?? item);
  for (const item of upsertItems) {
    if (!existingIds.has(item.id)) changedStock.push(item);
  }
  const lifecycle = reconcileOffTankTreatmentLifecycle(state, { ...state,
    stock: setStockSoldForOrders({ ...state, stock: changedStock, shipments: nextShipments }, nextOrders, state),
    shipments: nextShipments }, { operator, createId: uid, date: nowDatetimeInChina() });
  const nextStock = lifecycle.state.stock;
  const nextBatches = refreshBatchStockCounts(batches, nextStock);
  const upsertIdSet = new Set(upsertItems.map((item) => String(item?.id ?? "")));
  const stockUpdates = nextStock.filter((item) => upsertIdSet.has(String(item?.id ?? "")));
  const finalStockById = new Map(stockUpdates.map((item) => [String(item.id), item]));
  upsertItems = upsertItems.map((item) => finalStockById.get(String(item.id)) ?? item);
  if (options.requireReviewedPricingSnapshot && upsertItems.some((item) => {
    const submitted = proposedPricingItems.get(item.id);
    return Number(item.basePrice) !== Number(submitted?.basePrice) || item.priceMode !== submitted?.priceMode;
  })) {
    throw httpError(409, "待审批库存的商品价格或价格来源已变化，请退回后重新提交审批", "STOCK_APPROVAL_PRICING_STALE");
  }
  const previousBatchById = new Map(batches.map((batch) => [String(batch?.id ?? ""), batch]));
  const batchUpdates = nextBatches.filter((batch) =>
    stableJson(batch) !== stableJson(previousBatchById.get(String(batch?.id ?? "")))
  );
  const defaultAction = deleteIdSet.size > 0
    ? "删除记录"
    : upsertItems.some((item) => existingIds.has(item.id))
      ? "修改记录"
      : "添加记录";
  const defaultDetail = deleteIdSet.size > 0
    ? `删除入库记录 ${deleteIdSet.size} 条${affectedOrderIds.size > 0 ? `，保留并标记未出库订单 ${affectedOrderIds.size} 个` : ""}`
    : `保存入库记录 ${upsertItems.length} 条`;
  const operationLog = options.operationLog === null
    ? null
    : options.operationLog ?? {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "库存明细",
        action: defaultAction,
        detail: defaultDetail,
      };
  const nextState = {
    ...state,
    stock: nextStock,
    batches: nextBatches,
    orders: nextOrders,
    shipments: nextShipments,
    ...(lifecycle.bioRecords.length ? { bioRecords: lifecycle.state.bioRecords } : {}),
    ...(deleteIdSet.size > 0 && state.publicCatalogPolicy ? {
      publicCatalogPolicy: {
        ...state.publicCatalogPolicy,
        hiddenStockIds: (Array.isArray(state.publicCatalogPolicy.hiddenStockIds) ? state.publicCatalogPolicy.hiddenStockIds : [])
          .filter((id) => !deleteIdSet.has(String(id))),
      },
    } : {}),
    operationLogs: operationLog ? pushOperationLog(operationLogs, operationLog) : operationLogs,
  };
  return {
    nextState,
    stock: nextStock,
    batches: nextBatches,
    orders: nextOrders,
    shipments: nextShipments,
    orderUpdates,
    shipmentUpdates,
    stockUpdates,
    batchUpdates,
    bioRecordUpdates: lifecycle.bioRecords,
    affectedOrderCount: affectedOrderIds.size,
    operationLog,
    upsertItems,
    deleteIds,
    existingIds,
    defaultAction,
    defaultDetail,
  };
}

function currentApprovalRequests(state = {}) {
  return Array.isArray(state.approvalRequests) ? state.approvalRequests : [];
}

function currentInventoryAdjustmentDrafts(state = {}) {
  return Array.isArray(state.inventoryAdjustmentDrafts) ? state.inventoryAdjustmentDrafts : [];
}

function inventoryAdjustmentDraftForUser(state, username, siteId = "") {
  const owner = String(username ?? "").trim();
  const matches = currentInventoryAdjustmentDrafts(state).filter(draft =>
    draft?.createdBy === owner && (!siteId || draft.siteId === siteId));
  // Old pages did not send a site. Never guess which of several drafts they meant.
  if (matches.length > 1) throw httpError(409, "有多份盘库草稿，请刷新并选择当前场地后重试", "INVENTORY_ADJUSTMENT_DRAFT_CONFLICT");
  return matches[0] ?? null;
}

function authorizedInventoryDraft(req, state, siteId) {
  const account = refreshLockedMutationAuth(req, state);
  if (!hasModulePermission(account, "stockIn", "create") && !hasModulePermission(account, "stockIn", "delete")) {
    throw httpError(403, "当前账号没有盘库权限");
  }
  const draft = inventoryAdjustmentDraftForUser(state, authenticatedOperator(req), siteId);
  const target = siteId || draft?.siteId;
  if (target && !visibleSiteIdsForAccount(account, state).includes(target)) {
    throw httpError(403, "无权访问该场地的盘库草稿，请核对当前场地");
  }
  return draft;
}

function normalizeInventoryAdjustmentDraft(state = {}, input = {}, req, existingDraft = null) {
  const siteId = normalizeSiteId(input?.siteId);
  if (!siteId || siteId === ALL_SITE_ID) throw new Error("盘库草稿必须选择具体场地");
  const visibleSiteIds = visibleSiteIdsForAccount(req.auth?.account, state);
  if (!visibleSiteIds.includes(siteId)) throw new Error("无权盘点该场地库存");
  const productIds = new Set((Array.isArray(state.products) ? state.products : [])
    .map((product) => String(product?.id ?? "")).filter(Boolean));
  const siteBatches = (Array.isArray(state.batches) ? state.batches : [])
    .filter((batch) => matchesSite(batch, siteId));
  const batchById = new Map(siteBatches
    .map((batch) => [String(batch?.id ?? ""), batch]).filter(([id]) => Boolean(id)));
  const batchIds = new Set(batchById.keys());
  const tankIds = new Set((Array.isArray(state.tankGroups) ? state.tankGroups : [])
    .filter((group) => matchesSite(group, siteId))
    .flatMap((group) => (Array.isArray(group?.subTanks) ? group.subTanks : []))
    .map((tank) => String(tank?.id ?? "")).filter(Boolean));
  const hasExactDraftShape = Array.isArray(input?.removeStockIds) || Array.isArray(input?.additions);
  if (!hasExactDraftShape && input?.lines?.length > 500) throw new Error("单张盘库草稿最多登记 500 组调整项");
  const legacyLines = !hasExactDraftShape
    ? (Array.isArray(input?.lines) ? input.lines : []).map((line) => {
        const quantity = Number(line?.quantity ?? 0);
        const normalized = {
          id: String(line?.id || uid("adjust-line")),
          subTankId: String(line?.subTankId ?? "").trim(),
          productId: String(line?.productId ?? "").trim(),
          batchId: String(line?.batchId ?? "").trim(),
          direction: line?.direction === "remove" ? "remove" : "add",
          quantity,
        };
        if (!tankIds.has(normalized.subTankId)) throw new Error("盘库草稿中存在无效缸位");
        if (!productIds.has(normalized.productId)) throw new Error("盘库草稿中存在无效商品");
        if (!batchIds.has(normalized.batchId)) throw new Error("盘库草稿中存在无效采购批次");
        if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 1000) {
          throw new Error("盘库调整数量必须是 1 至 1000 的整数");
        }
        return normalized;
      })
    : [];

  const rawRemoveStockIds = Array.isArray(input?.removeStockIds) ? input.removeStockIds : [];
  if (rawRemoveStockIds.length > 5000) throw new Error("单张盘库草稿最多减少 5000 条库存");
  const removeStockIds = [...new Set(rawRemoveStockIds
    .map((id) => String(id ?? "").trim())
    .filter(Boolean))];
  const stockById = new Map();
  for (const item of state.stock ?? []) {
    const id = String(item?.id ?? "");
    if (id) stockById.set(id, stockById.has(id) ? null : item);
  }
  for (const stockId of removeStockIds) {
    const item = stockById.get(stockId);
    if (!item || !matchesSite(item, siteId)) throw new Error("盘库草稿中的部分库存已不存在，请刷新后重试");
    if (item?.lost) throw new Error("已损耗库存不能加入盘库减少项");
  }

  const today = todayInChina();
  const rawAdditions = Array.isArray(input?.additions) ? input.additions : [];
  if (rawAdditions.length > 500) throw new Error("单张盘库草稿最多登记 500 组增加项");
  const additions = rawAdditions.map((addition) => {
    const quantity = Number(addition?.quantity ?? 0);
    const normalized = {
      id: String(addition?.id || uid("adjust-add")),
      subTankId: String(addition?.subTankId ?? "").trim(),
      productId: String(addition?.productId ?? "").trim(),
      batchId: String(addition?.batchId ?? "").trim(),
      quantity,
      status: ["healthy", "feeding", "sick"].includes(addition?.status) ? addition.status : "healthy",
      inDate: String(addition?.inDate ?? "").trim(),
      basePrice: Number(addition?.basePrice ?? 0),
      ...(addition?.priceMode !== undefined ? { priceMode: addition.priceMode } : {}),
      ...(addition?.priceOverridden !== undefined ? { priceOverridden: addition.priceOverridden } : {}),
      code: String(addition?.code ?? "").trim().slice(0, 100),
      notes: String(addition?.notes ?? "").trim().slice(0, 500),
    };
    if (!tankIds.has(normalized.subTankId)) throw new Error("盘库草稿中存在无效缸位");
    if (!productIds.has(normalized.productId)) throw new Error("盘库草稿中存在无效商品");
    if (!batchIds.has(normalized.batchId)) throw new Error("盘库草稿中存在无效采购批次");
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 1000) {
      throw new Error("盘库增加数量必须是 1 至 1000 的整数");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized.inDate) || !Number.isFinite(Date.parse(normalized.inDate)) || new Date(normalized.inDate).toISOString().slice(0, 10) !== normalized.inDate) throw new Error("盘库增加项必须填写有效入库日期");
    if (normalized.inDate > today) throw new Error("盘库增加项的入库日期不能晚于今天");
    const batchArrivalDate = String(batchById.get(normalized.batchId)?.arrivalDate ?? "");
    if (batchArrivalDate && normalized.inDate < batchArrivalDate) {
      throw new Error("盘库增加项的入库日期不能早于采购批次到货日期");
    }
    if (normalized.priceMode !== "product" && (!Number.isFinite(normalized.basePrice) || normalized.basePrice <= 0)) {
      throw new Error("盘库增加项的单条售价必须大于 0");
    }
    if (quantity > 1) normalized.code = "";
    return normalizeStockPricing(normalized, (state.products ?? []).find((product) => String(product?.id ?? "") === normalized.productId));
  });
  if (new Set(additions.map((item) => item.id)).size !== additions.length) {
    throw new Error("盘库增加项编号重复，请刷新后重试");
  }
  const totalAdditionCount = additions.reduce((sum, item) => sum + item.quantity, 0);
  if (totalAdditionCount > 5000) throw new Error("单张盘库草稿最多增加 5000 条库存");

  if (legacyLines.some((line) => line.direction === "add") || additions.length > 0) {
    requireModulePermissionForAuth(req, "stockIn", "create");
  }
  if (legacyLines.some((line) => line.direction === "remove") || removeStockIds.length > 0) {
    requireModulePermissionForAuth(req, "stockIn", "delete");
  }
  const now = new Date().toISOString();
  const activeSubTankId = String(input?.activeSubTankId ?? "").trim();
  return {
    id: String(existingDraft?.id ?? input?.id ?? uid("adjustment-draft")),
    siteId,
    removeStockIds,
    additions,
    ...(tankIds.has(activeSubTankId) ? { activeSubTankId } : {}),
    ...(!hasExactDraftShape && legacyLines.length > 0 ? { lines: legacyLines } : {}),
    notes: String(input?.notes ?? "").trim().slice(0, 1000),
    createdAt: String(existingDraft?.createdAt ?? now),
    updatedAt: now,
    createdBy: authenticatedOperator(req),
    createdByName: authenticatedOperatorName(req),
  };
}

function replaceInventoryAdjustmentDraft(state, draft) {
  const others = currentInventoryAdjustmentDrafts(state).filter(item =>
    item?.createdBy !== draft.createdBy || item.siteId !== draft.siteId);
  if (others.length >= 500 && others.length === currentInventoryAdjustmentDrafts(state).length) {
    throw httpError(409, "盘库草稿数量已达上限，请联系管理员核对");
  }
  return [draft, ...others];
}

function clearInventoryAdjustmentDraft(state, username, draftId, siteId) {
  if (!username || !draftId || !siteId) return currentInventoryAdjustmentDrafts(state);
  return currentInventoryAdjustmentDrafts(state).filter(draft =>
    draft?.createdBy !== username || draft.id !== draftId || draft.siteId !== siteId);
}

function stockApprovalDetailsForRequest(state = {}, approvalRequest = {}) {
  const review = stockApprovalReviewDetails(approvalRequest, state);
  return stockApprovalDetailsForResponse(review.stockDetails);
}

function stockApprovalPlan(state = {}, mutation = {}, req, adjustmentContext = null) {
  const isInventoryAdjustment = adjustmentContext?.kind === "inventory_adjustment";
  const effectiveChange = filterEffectiveStockMutation({
    stock: state.stock,
    upsertItems: mutation.upsertItems,
    deleteIds: mutation.deleteIds,
  });
  if (effectiveChange.upsertItems.length === 0 && effectiveChange.deleteIds.length === 0) {
    const error = new Error("库存内容没有发生变化，无需保存或提交审批");
    error.statusCode = 409;
    error.code = "NO_STOCK_CHANGES";
    throw error;
  }
  const effectiveUpsertItems = effectiveChange.upsertItems;
  const effectiveDeleteIds = effectiveChange.deleteIds;
  const batchById = new Map((Array.isArray(state.batches) ? state.batches : [])
    .map((batch) => [String(batch?.id ?? ""), batch]));
  const classification = classifyStockMutationForApproval({
    isAdmin: req.auth?.account?.accessRole === "admin",
    existingIds: mutation.existingIds,
    upsertItems: effectiveUpsertItems,
    deleteIds: effectiveDeleteIds,
    stock: state.stock,
    batches: Array.isArray(state.batches) ? state.batches : [],
  });
  const adjustmentRequiresApproval = isInventoryAdjustment && req.auth?.account?.accessRole !== "admin";
  if (!classification.requiresApproval && !adjustmentRequiresApproval) return null;
  const { updatedItems, lateItems, hasDeletes } = classification;

  const stockById = new Map((Array.isArray(state.stock) ? state.stock : [])
    .map((item) => [String(item?.id ?? ""), item]));
  const lateBatchIds = [...new Set(lateItems.map((item) => item.batchId))];
  const lateBatchLabels = lateBatchIds
    .map((id) => String(batchById.get(id)?.batchNo ?? id))
    .filter(Boolean);
  const deletedCodes = effectiveDeleteIds
    .map((id) => String(stockById.get(id)?.code ?? id).trim())
    .filter(Boolean);
  const updatedCodes = updatedItems
    .map((item) => String(stockById.get(String(item?.id ?? ""))?.code ?? item?.code ?? item?.id ?? "").trim())
    .filter(Boolean);
  const actionCount = Number(hasDeletes) + Number(updatedItems.length > 0) + Number(lateItems.length > 0);
  const approvalAction = isInventoryAdjustment
    ? "inventory_adjustment"
    : actionCount > 1
    ? "mixed_stock_change"
    : hasDeletes
      ? "delete_stock"
      : updatedItems.length > 0
        ? "update_stock"
        : "add_stock_to_old_batch";
  const title = isInventoryAdjustment
    ? "盘库调整待审批"
    : approvalAction === "delete_stock"
    ? "库存删除待审批"
    : approvalAction === "update_stock"
      ? "库存修改待审批"
      : approvalAction === "add_stock_to_old_batch"
        ? "超时批次入库待审批"
        : "库存变更待审批";
  const details = [];
  if (hasDeletes) {
    const codeSummary = deletedCodes.slice(0, 6).join("、");
    details.push(`申请删除 ${effectiveDeleteIds.length} 条库存${codeSummary ? `（${codeSummary}${deletedCodes.length > 6 ? "等" : ""}）` : ""}`);
  }
  if (updatedItems.length > 0) {
    const codeSummary = updatedCodes.slice(0, 6).join("、");
    details.push(`申请修改 ${updatedItems.length} 条库存${codeSummary ? `（${codeSummary}${updatedCodes.length > 6 ? "等" : ""}）` : ""}`);
  }
  if (lateItems.length > 0) {
    details.push(`申请向创建已超过 48 小时的批次「${lateBatchLabels.join("、")}」补录 ${lateItems.length} 条库存`);
  }
  const expectation = buildStockMutationExpectation(state, {
    upsert: effectiveUpsertItems,
    deleteIds: effectiveDeleteIds,
  });
  const changedItems = [
    ...effectiveUpsertItems,
    ...effectiveDeleteIds.map((stockId) => stockById.get(String(stockId ?? ""))).filter(Boolean),
  ];
  const changedSiteIds = [...new Set(changedItems.map((item) => authoritativeStockMutationSiteId(state, item)))];
  if (changedSiteIds.length !== 1) {
    const error = new Error("一次库存审批只能涉及一个场地，请按场地分别提交");
    error.statusCode = 400;
    error.code = "STOCK_APPROVAL_SITE_MIXED";
    throw error;
  }
  const payload = {
    upsert: effectiveUpsertItems,
    deleteIds: effectiveDeleteIds,
    siteId: changedSiteIds[0],
    ...expectation,
  };
  const stockDetails = buildStockChangeSnapshot({
    upsertItems: effectiveUpsertItems,
    deleteIds: effectiveDeleteIds,
    stock: state.stock,
    products: state.products,
    species: state.species,
    batches: state.batches,
    tankGroups: state.tankGroups,
    orders: state.orders,
  });
  if (isInventoryAdjustment) {
    const { addCount, removeCount, updateCount } = stockDetails.totals;
    details.length = 0;
    details.push(
      `申请盘库调整 ${stockDetails.tanks.length} 个缸位` +
      `（增加 ${addCount} 条、减少 ${removeCount} 条${updateCount > 0 ? `、修改 ${updateCount} 条` : ""}）`
    );
  }
  const createdBy = authenticatedOperator(req);
  const adjustmentSignature = isInventoryAdjustment
    ? stockChangeAdjustmentSignature(stockDetails)
    : null;
  const requestKey = createHash("sha256")
    .update(`${createdBy}\0${approvalAction}\0${stableJson(adjustmentSignature ?? stockDetails.signature)}`)
    .digest("hex");
  return {
    approvalAction,
    title,
    message: `${details.join("；")}。批准后才会统一执行。`,
    responseMessage: isInventoryAdjustment
      ? "盘库调整申请已提交管理员审批，批准前库存不会变更"
      : approvalAction === "delete_stock"
        ? "删除申请已提交管理员审批，批准前库存不会删除"
        : approvalAction === "update_stock"
        ? "修改申请已提交管理员审批，批准前库存不会变更"
        : approvalAction === "add_stock_to_old_batch"
          ? "该批次创建已超过 48 小时，入库申请已提交管理员审批"
          : "库存变更已提交管理员审批，批准前不会执行",
    payload,
    stockDetails,
    requestKey,
    siteId: changedSiteIds[0],
  };
}

function findSubTankMatches(state = {}, subTankId) {
  const targetId = String(subTankId ?? "").trim();
  if (!targetId) return [];
  const matches = [];
  for (const group of Array.isArray(state.tankGroups) ? state.tankGroups : []) {
    for (const subTank of Array.isArray(group.subTanks) ? group.subTanks : []) {
      if (String(subTank?.id ?? "").trim() === targetId) matches.push({ group, subTank });
    }
  }
  return matches;
}

function findSubTank(state = {}, subTankId) {
  return findSubTankMatches(state, subTankId)[0] ?? null;
}

function requireUniqueSubTank(state = {}, subTankId, label = "缸位") {
  const matches = findSubTankMatches(state, subTankId);
  if (matches.length === 1) return matches[0];
  const error = new Error(matches.length === 0
    ? `${label}不存在或已被删除`
    : `${label}编号不唯一，请先修复缸位数据`);
  error.statusCode = matches.length === 0 ? 400 : 409;
  error.code = matches.length === 0 ? "SUB_TANK_NOT_FOUND" : "SUB_TANK_ID_NOT_UNIQUE";
  throw error;
}

function subTankDisplayName(state = {}, subTankId) {
  const found = findSubTank(state, subTankId);
  return found ? `${found.group.name} / ${found.subTank.name}` : "未知缸位";
}

function dailyLogGroupId(state = {}, log = {}) {
  const explicitGroupId = String(log?.tankGroupId ?? "").trim();
  if (explicitGroupId) return explicitGroupId;
  const subTankId = String(log?.subTankId ?? "").trim();
  if (!subTankId) return "";
  return findSubTank(state, subTankId)?.group?.id ?? "";
}

function activeStockItemsInTankGroup(state = {}, tankGroupId, subTankId = "") {
  const group = (Array.isArray(state.tankGroups) ? state.tankGroups : [])
    .find((item) => String(item?.id ?? "") === String(tankGroupId ?? ""));
  if (!group) return [];
  const subTankIds = new Set(
    (Array.isArray(group.subTanks) ? group.subTanks : [])
      .map((tank) => String(tank?.id ?? ""))
      .filter(Boolean)
  );
  const shippedIds = shippedOutStockIds(state);
  return (Array.isArray(state.stock) ? state.stock : [])
    .filter((item) => subTankIds.has(String(item?.subTankId ?? "")) && (!subTankId || String(item?.subTankId ?? "") === subTankId) && isPhysicallyInTank(item, shippedIds) && !hasOffTankTreatment(item));
}

function dailyLogRecordText(log = {}) {
  const action = String(log?.action ?? "").trim();
  const notes = String(log?.notes ?? "").trim();
  return `缸组养护：${action}${notes ? `；备注：${notes}` : ""}`;
}

function dailyLogScopeNormalized(previous, next, previousGroupId) {
  return Boolean(previous && previousGroupId === next?.tankGroupId && previous.subTankId && !next?.subTankId);
}

function syncedDailyLogRecord(state = {}, log = {}, stockItem = {}, existingRecord = null, groupChanged = false) {
  const found = findSubTank(state, stockItem.subTankId);
  const group = (Array.isArray(state.tankGroups) ? state.tankGroups : [])
    .find((item) => String(item?.id ?? "") === String(log.tankGroupId ?? ""));
  const preserveSnapshot = existingRecord && !groupChanged;
  return {
    id: String(existingRecord?.id ?? `bio-daily-${log.id}-${stockItem.id}`),
    siteId: normalizeSiteId(log.siteId ?? stockItem.siteId),
    stockItemId: String(stockItem.id),
    date: String(log.date),
    text: dailyLogRecordText(log),
    // Tank media belongs to the tank log. Copying it to every fish would replace
    // individual public-catalog thumbnails with a whole-tank image.
    photos: Array.isArray(existingRecord?.photos) ? existingRecord.photos : [],
    videos: Array.isArray(existingRecord?.videos) ? existingRecord.videos : [],
    sourceType: "dailyLog",
    sourceLogId: String(log.id),
    ...(Object.hasOwn(log, "publicHidden") ? { publicHidden: log.publicHidden === true } : {}),
    tankGroupId: String(log.tankGroupId),
    tankGroupName: preserveSnapshot
      ? String(existingRecord.tankGroupName ?? group?.name ?? "")
      : String(group?.name ?? found?.group?.name ?? ""),
    subTankId: preserveSnapshot
      ? String(existingRecord.subTankId ?? stockItem.subTankId ?? "")
      : String(stockItem.subTankId ?? ""),
    subTankName: preserveSnapshot
      ? String(existingRecord.subTankName ?? found?.subTank?.name ?? "")
      : String(found?.subTank?.name ?? ""),
    tankLocation: preserveSnapshot
      ? String(existingRecord.tankLocation ?? found?.group?.location ?? "")
      : String(found?.group?.location ?? ""),
    operator: String(log.operator ?? ""),
  };
}

function syncDailyLogToBioRecords(state = {}, bioRecords = [], normalizedLog = {}, previousLog = null) {
  const previousGroupId = dailyLogGroupId(state, previousLog);
  const scopeNormalized = dailyLogScopeNormalized(previousLog, normalizedLog, previousGroupId);
  const groupChanged = previousLog && (previousGroupId !== normalizedLog.tankGroupId || !scopeNormalized && String(previousLog.subTankId ?? "") !== String(normalizedLog.subTankId ?? ""));
  const existingForLog = (Array.isArray(bioRecords) ? bioRecords : [])
    .filter((record) => record?.sourceType === "dailyLog" && String(record?.sourceLogId ?? "") === String(normalizedLog.id));
  const existingByStockId = new Map(existingForLog.map((record) => [String(record.stockItemId), record]));
  const preservedStockIds = !groupChanged && Array.isArray(previousLog?.syncedStockItemIds)
    ? previousLog.syncedStockItemIds.map(String).filter(Boolean)
    : null;
  const targetItems = preservedStockIds
    ? preservedStockIds
        .map((id) => (Array.isArray(state.stock) ? state.stock : []).find((item) => String(item?.id ?? "") === id))
        .filter(Boolean)
    : activeStockItemsInTankGroup(state, normalizedLog.tankGroupId, normalizedLog.subTankId);
  const targetIds = targetItems.map((item) => String(item.id));
  const nextRecords = (Array.isArray(bioRecords) ? bioRecords : [])
    .filter((record) => !(record?.sourceType === "dailyLog" && String(record?.sourceLogId ?? "") === String(normalizedLog.id)));
  const syncedRecords = targetItems.map((item) =>
    syncedDailyLogRecord(state, normalizedLog, item, existingByStockId.get(String(item.id)), !!groupChanged)
  );
  return {
    log: {
      ...normalizedLog,
      syncedStockItemIds: targetIds,
      syncedAt: new Date().toISOString(),
    },
    bioRecords: [...nextRecords, ...syncedRecords],
    syncedCount: syncedRecords.length,
  };
}

function orderItemKeepsInventory(item = {}) {
  return !String(item?.inventoryRemovedAt ?? "").trim();
}

function findActiveOrderForStock(state = {}, stockItemId) {
  return (Array.isArray(state.orders) ? state.orders : []).find((order) =>
    order?.status !== "cancelled" &&
    Array.isArray(order.items) &&
    order.items.some((item) => item?.stockItemId === stockItemId && orderItemKeepsInventory(item))
  );
}

function stockSiteId(state = {}, stockItem = {}) {
  const tankSiteId = findSubTank(state, stockItem?.subTankId)?.group?.siteId;
  if (tankSiteId) return normalizeSiteId(tankSiteId);
  const explicit = String(stockItem?.siteId ?? "").trim();
  if (explicit) return normalizeSiteId(explicit);
  return normalizeSiteId();
}

function orderActiveStockIds(state = {}, excludeOrderId = "") {
  const ids = new Set();
  for (const order of Array.isArray(state.orders) ? state.orders : []) {
    if (!order || order.status === "cancelled" || String(order.id ?? "") === String(excludeOrderId ?? "")) continue;
    for (const item of Array.isArray(order.items) ? order.items : []) {
      if (!orderItemKeepsInventory(item)) continue;
      const id = String(item?.stockItemId ?? "");
      if (id) ids.add(id);
    }
  }
  return ids;
}

function shipmentBlocksInventory(shipment = {}) {
  return shipment?.status !== "preparing";
}

function shipmentActiveStockIds(state = {}, excludeShipmentId = "") {
  const ids = new Set();
  for (const shipment of Array.isArray(state.shipments) ? state.shipments : []) {
    if (!shipment || String(shipment.id ?? "") === String(excludeShipmentId ?? "") || !shipmentBlocksInventory(shipment)) continue;
    for (const id of Array.isArray(shipment.itemStockIds) ? shipment.itemStockIds : []) {
      const stockId = normalizeShipmentInventoryId(id);
      if (stockId) ids.add(stockId);
    }
  }
  return ids;
}

function normalizeMoney(value, label) {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`${label} must be a non-negative number`);
  return Number(amount.toFixed(2));
}

function normalizeMinReturnPrice(value) {
  return normalizeMoney(value, "Minimum return price");
}

function findProductById(state = {}, productId = "") {
  const id = String(productId ?? "").trim();
  return (Array.isArray(state.products) ? state.products : [])
    .find((product) => String(product?.id ?? "") === id);
}

async function assertUploadedReceiptImages(proof, { fingerprints = false } = {}) {
  const hashes = [];
  if (!Array.isArray(proof) || !proof.length || proof.length > 30 || proof.some(value => !isReceiptProofImageUrl(value))) {
    throw httpError(400, "登记收款必须上传真实的图片凭证，请先上传图片", "PAYMENT_PROOF_EVIDENCE_REQUIRED");
  }
  for (const value of proof) {
    try {
      let fingerprint;
      if (value.startsWith("/uploads/")) {
        const path = localUploadPathFromUrl(new URL(value, "https://fishroom.invalid").pathname);
        if (!path) throw new Error("Invalid proof path");
        const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
        try {
          const metadata = await handle.stat();
          if (!metadata.isFile() || metadata.size <= 0) throw new Error("Empty image");
          const bytes = Buffer.alloc(64); const read = await handle.read(bytes, 0, 64, 0);
          validateImageUploadBuffer(bytes.subarray(0, read.bytesRead), mimeForExtension(extname(path)));
          if (fingerprints) {
            const sha = createHash("sha256"), md5 = createHash("md5");
            for await (const chunk of createReadStream(path, { fd: handle.fd, start: 0, autoClose: false })) { sha.update(chunk); md5.update(chunk); }
            fingerprint = { sha256: sha.digest("hex").slice(0, 24), md5: md5.digest("hex") };
          }
        } finally { await handle.close(); }
      } else {
        const key = cosKeyFromUrl(value), client = getCosClient("download");
        if (!key || !client) throw new Error("Untrusted proof source");
        fingerprint = await new Promise((resolveProof, rejectProof) => client.headObject({ Bucket: cosConfig.bucket, Region: cosConfig.region, Key: key }, (error, data = {}) => {
          const size = Number(data.ContentLength || upstreamHeader(data.headers, "content-length"));
          const mime = normalizeMediaMime(data.ContentType || upstreamHeader(data.headers, "content-type"));
          if (error || !Number.isSafeInteger(size) || size <= 0 || !isSupportedImageMime(mime)) rejectProof(error || new Error("Invalid uploaded image"));
          else {
            const etag = String(data.ETag || upstreamHeader(data.headers, "etag") || "").replaceAll('"', "").trim().toLowerCase();
            const contentHash = /(?:^|\/)([a-f0-9]{24})\.[a-z0-9]+$/i.exec(key)?.[1]?.toLowerCase();
            if (fingerprints && !contentHash && !/^[a-f0-9]{32}$/.test(etag)) rejectProof(new Error("Missing uploaded image fingerprint"));
            else resolveProof({ ...(contentHash ? { sha256: contentHash } : {}), ...(/^[a-f0-9]{32}$/.test(etag) ? { md5: etag } : {}) });
          }
        }));
      }
      if (fingerprints) hashes.push(fingerprint);
    } catch { throw httpError(400, "收款凭证图片不存在或格式无效，请重新上传后登记", "PAYMENT_PROOF_EVIDENCE_REQUIRED"); }
  }
  return hashes;
}

async function assertUploadedPackingMedia(pictures, videos) {
  if (pictures.length) {
    let fingerprints;
    try { fingerprints = await assertUploadedReceiptImages(pictures, { fingerprints: true }); }
    catch { throw httpError(400, "打包照片不存在或格式无效，请重新上传", "PACKING_PHOTO_INVALID"); }
    const seen = new Set();
    for (const fingerprint of fingerprints) {
      const identities = Object.entries(fingerprint || {}).map(([kind, hash]) => `${kind}:${hash}`);
      if (identities.some(identity => seen.has(identity))) throw httpError(400, "请拍摄两张不同的打包照片，同一张图片不能重复使用", "PACKING_MEDIA_DUPLICATED");
      identities.forEach(identity => seen.add(identity));
    }
  }
  for (const value of videos) {
    try {
      if (value.startsWith("/uploads/")) {
        const path = localUploadPathFromUrl(new URL(value, "https://fishroom.invalid").pathname);
        if (!path) throw new Error("Invalid video path");
        const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size <= 0) throw new Error("Empty video");
          const bytes = Buffer.alloc(64), read = await handle.read(bytes, 0, 64, 0);
          if (!videoHeaderMatchesMime(bytes.subarray(0, read.bytesRead), mimeForExtension(extname(path)))) throw new Error("Invalid video");
        } finally { await handle.close(); }
      } else {
        const key = cosKeyFromUrl(value), client = getCosClient("download");
        if (!key || !client) throw new Error("Untrusted video source");
        await new Promise((resolveVideo, rejectVideo) => client.headObject({ Bucket: cosConfig.bucket, Region: cosConfig.region, Key: key }, (error, data = {}) => {
          const size = Number(data.ContentLength || upstreamHeader(data.headers, "content-length"));
          const mime = normalizeMediaMime(data.ContentType || upstreamHeader(data.headers, "content-type"));
          if (error || !Number.isSafeInteger(size) || size <= 0 || !SUPPORTED_VIDEO_MIMES.has(mime)) rejectVideo(error || new Error("Invalid video"));
          else resolveVideo();
        }));
      }
    } catch { throw httpError(400, "自提视频不存在或格式无效，请重新上传打包前鱼只视频", "PACKING_VIDEO_INVALID"); }
  }
}

function normalizePaymentRecord(record = {}) {
  if (String(record.id ?? "").startsWith("sv_") || record.storedValueRequestId != null ||
      record.recordSource === "stored_value" || record.channel === "stored_value" || String(record.paymentMethodId ?? "").trim() === "stored_value") {
    throw httpError(409, "储值抵扣只能由审批入账", "STORED_VALUE_APPROVAL_REQUIRED");
  }
  const type = String(record.type ?? "");
  if (!["deposit", "balance", "shipping_fee", "refund", "other"].includes(type)) {
    throw new Error("Invalid payment type");
  }
  const channel = normalizePaymentChannel(record.channel);
  if (record.channel && !channel) throw new Error("Invalid payment channel");
  const verificationStatus = paymentVerificationStatus(record);
  const recordSource = ["order", "finance", "platform", "statement"].includes(String(record.recordSource ?? ""))
    ? String(record.recordSource)
    : "finance";
  const refundMethod = type === "refund"
    ? ["platform", "account"].includes(String(record.refundMethod ?? ""))
      ? String(record.refundMethod)
      : refundMethodForChannel(channel)
    : undefined;
  return {
    id: String(record.id || uid("pay")),
    time: String(record.time || nowDatetimeInChina()),
    type,
    amount: normalizeMoney(record.amount, "Payment amount"),
    paymentMethodId: String(record.paymentMethodId ?? "").trim(),
    paymentMethodName: String(record.paymentMethodName ?? "").trim(),
    ...(channel ? { channel } : {}),
    account: String(record.account ?? "").trim(),
    externalTransactionNo: String(record.externalTransactionNo ?? "").trim(),
    statementId: String(record.statementId ?? "").trim(),
    ...(record.statementOriginal && typeof record.statementOriginal === "object"
      ? {
        statementOriginal: {
          time: String(record.statementOriginal.time ?? ""),
          externalTransactionNo: String(record.statementOriginal.externalTransactionNo ?? ""),
          recordSource: String(record.statementOriginal.recordSource ?? "order"),
          notes: String(record.statementOriginal.notes ?? ""),
        },
      }
      : {}),
    matchMethod: ["auto", "owner", "finance"].includes(String(record.matchMethod ?? ""))
      ? String(record.matchMethod)
      : "",
    verificationStatus,
    recordSource,
    ...(refundMethod ? { refundMethod } : {}),
    ...(type === "refund" ? refundMetadataSnapshot(record) : {}),
    recordedBy: String(record.recordedBy ?? "").trim(),
    ...(record.paymentProofClaimId ? { paymentProofClaimId: String(record.paymentProofClaimId) } : {}),
    ...(record.shippingAmount != null ? { shippingAmount: normalizeMoney(record.shippingAmount, "Shipping payment amount") } : {}),
    ...(record.refundCategory === "shipping_fee" ? { refundCategory: "shipping_fee" } : {}),
    ...(Array.isArray(record.evidenceAttachments) ? { evidenceAttachments: record.evidenceAttachments } : {}),
    verifiedAt: verificationStatus === "verified" ? String(record.verifiedAt ?? "").trim() : "",
    verifiedBy: verificationStatus === "verified" ? String(record.verifiedBy ?? "").trim() : "",
    proof: Array.isArray(record.proof) ? record.proof : [],
    notes: String(record.notes ?? ""),
  };
}

const PAYMENT_TYPE_LABELS = {
  deposit: "定金",
  balance: "尾款",
  shipping_fee: "运费",
  refund: "退款",
  other: "其他",
};

function paymentTypeLabel(type = "") {
  return PAYMENT_TYPE_LABELS[type] || String(type || "资金记录");
}

function normalizeOrderNoValue(value) {
  const match = String(value ?? "").match(/(\d+)$/);
  return match ? Number(match[1]) || 0 : 0;
}

function nextOrderNo(state = {}) {
  const year = new Date(Date.now() + 8 * 60 * 60 * 1000).getFullYear();
  const maxNo = (Array.isArray(state.orders) ? state.orders : [])
    .map((order) => String(order?.orderNo ?? ""))
    .filter((value) => value.startsWith(`SO-${year}-`))
    .reduce((max, value) => Math.max(max, normalizeOrderNoValue(value)), 0);
  return `SO-${year}-${String(maxNo + 1).padStart(3, "0")}`;
}

function shippingSettlementDetail(order = {}, shipments = []) {
  const related = (Array.isArray(shipments) ? shipments : []).filter(item => String(item?.orderId) === String(order.id));
  const version = createHash("sha256").update(stableJson({ order, shipments: related })).digest("hex");
  return { ...shippingSettlementSummary(order, related, calcAmountDueForOrder(order, shipments)), version };
}

const SHIPPING_PAYMENT_METADATA = ["shippingAmount", "refundCategory", "evidenceAttachments"];
function assertShippingPaymentMetadataUnchanged(before = {}, after = {}, { partial = false } = {}) {
  for (const key of SHIPPING_PAYMENT_METADATA) {
    if (partial && !Object.prototype.hasOwnProperty.call(after, key)) continue;
    if (stableJson(before[key]) !== stableJson(after[key])) {
      throw httpError(409, "运费款项分配和退款凭证只能通过专用入口登记，不能手工修改", "SHIPPING_PAYMENT_METADATA_IMMUTABLE");
    }
  }
}

function getBillableShippingFeeForOrder(order = {}, shipments = []) {
  if (hasShippingSettlement(order)) return shippingSettlementSummary(order, shipments).shippingDue;
  const mode = normalizeShippingFeeMode(order?.shippingFeeMode, order?.source);
  if (mode === "collect") return 0;
  const activeShipments = shipments.filter((shipment) =>
    shipment?.orderId === order.id && shipmentBlocksInventory(shipment)
  );
  if (activeShipments.length === 0) return Number(order.shippingFee ?? 0);
  if (shipmentsHavePendingActualShippingFee(mode, activeShipments)) {
    return Number(order.shippingFee ?? 0);
  }
  return activeShipments.reduce((sum, shipment) => sum + Number(shipment.actualShippingFee ?? 0), 0);
}

function orderSettlementFees(order, shipments, { hasPlatformSettlement = false, includePending = false } = {}) {
  return orderReceivable(order, shipments, {
    billableShippingFee: getBillableShippingFeeForOrder(order, shipments),
    hasPlatformSettlement,
    includePending,
  });
}

function calcAmountDueForOrder(order = {}, shipments = []) {
  return orderSettlementFees(order, shipments).calculatedReceivable;
}

// Match the same registered ledger used for the cash limit. Pending
// after-sales refunds must not make room for a second collection.
function calcRegisteredAmountDueForOrder(order, shipments) {
  return orderSettlementFees(order, shipments, { includePending: true }).calculatedReceivable;
}

function calcAmountPaidForOrder(order = {}) {
  return Number((Array.isArray(order.payments) ? order.payments : [])
    .filter(isPaymentVerified)
    .reduce((sum, payment) => payment?.type === "refund"
      ? sum - Number(payment?.amount ?? 0)
      : sum + Number(payment?.amount ?? 0), 0)
    .toFixed(2));
}

function getOrderFinancialStateForOrder(order = {}, shipments = []) {
  const balance = calcAmountDueForOrder(order, shipments) - calcAmountPaidForOrder(order);
  if (balance > 0.005) return { kind: "payable", amount: Number(balance.toFixed(2)) };
  if (balance < -0.005) return { kind: "refundable", amount: Number(Math.abs(balance).toFixed(2)) };
  return { kind: "paid", amount: 0 };
}

function shipmentPaymentGateForOrder(order = {}, shipments = []) {
  return shipmentPaymentGate(order, calcAmountDueForOrder(order, shipments));
}

function resolveShipmentGateNotifications(notifications = [], orderId = "", gate = {}, operator = "system") {
  const resolution = {
    verified: "finance_verified",
    platform_exempt: "platform_exempt",
    offline_credit: "offline_credit",
    credit_approved: "credit_confirmed",
  }[gate?.status];
  if (!resolution) return notifications;
  const resolved = resolveCreditSaleNotifications(
    notifications,
    orderId,
    resolution,
    operator,
    new Date().toISOString()
  );
  return resolved.changed ? resolved.notifications : notifications;
}

function creditApprovalSensitiveSnapshot(order = {}) {
  return stableJson({
    source: String(order?.source ?? ""),
    paymentMethodId: String(order?.paymentMethodId ?? ""),
    paymentChannel: String(order?.paymentChannel ?? ""),
    paymentAccount: String(order?.paymentAccount ?? ""),
    contactPersonnelId: String(order?.contactPersonnelId ?? ""),
    contactPerson: String(order?.contactPerson ?? ""),
    items: Array.isArray(order?.items) ? order.items : [],
    shippingFee: Number(order?.shippingFee ?? 0),
    packagingFee: Number(order?.packagingFee ?? 0),
    discount: Number(order?.discount ?? 0),
  });
}

function roundFinance(value) {
  return Number(Number(value || 0).toFixed(2));
}

function financePaymentTotals(order = {}) {
  return verifiedPaymentTotals(order?.payments);
}

function orderLogisticsStatusForFinance(order = {}, shipments = []) {
  if (order?.status === "cancelled") return "已取消";
  if (order?.status === "completed") return "已完成";
  if (order?.status === "damaged") return "已报损";
  const related = shipments.filter((shipment) =>
    String(shipment?.orderId ?? "") === String(order?.id ?? "") && shipment?.status !== "preparing"
  );
  if (related.some((shipment) => shipment?.status === "damaged")) return "已报损";
  if (related.length === 0) return "待出库";
  if (related.every((shipment) => shipment?.status === "delivered")) return "已签收";
  if (related.some((shipment) => shipment?.status === "shipped")) return "运输中";
  if (related.some((shipment) => shipment?.status === "outbound")) return "已出库";
  return "待发货";
}

function financeStatusLabel(order = {}, balance = 0, received = 0, hasPlatformSettlement = false, pendingCount = 0) {
  if (order?.status === "cancelled") return "已取消";
  if (pendingCount > 0) return "待核对";
  if (hasPlatformSettlement) return Math.abs(balance) <= 0.01 ? "已核销" : "有差异";
  if (balance < -0.01) return "待退款";
  if (balance <= 0.01) return "已核销";
  if (received > 0.01) return "部分收款";
  return "未核销";
}

function settlementRecordFromRow(row = {}) {
  const data = row?.data && typeof row.data === "object" ? row.data : {};
  return {
    ...data,
    batchId: String(row?.batch_id ?? data.batchId ?? ""),
    importedAt: row?.created_at ? new Date(row.created_at).toISOString() : "",
  };
}

function financeTransferFromRow(row = {}) {
  const expectedAmount = roundFinance(row?.expected_amount);
  const actualAmount = roundFinance(row?.actual_amount);
  return {
    id: String(row?.id ?? ""),
    siteId: String(row?.site_id ?? ""),
    channel: normalizePaymentChannel(row?.channel),
    sourceAccount: String(row?.source_account ?? ""),
    targetAccount: String(row?.target_account ?? ""),
    expectedAmount,
    actualAmount,
    difference: roundFinance(actualAmount - expectedAmount),
    transferredAt: String(row?.transferred_at ?? ""),
    transactionNo: String(row?.transaction_no ?? ""),
    status: row?.status === "verified" ? "verified" : "pending",
    importBatchIds: Array.isArray(row?.import_batch_ids) ? row.import_batch_ids.map(String) : [],
    proof: Array.isArray(row?.proof) ? row.proof : [],
    notes: String(row?.notes ?? ""),
    createdAt: row?.created_at ? new Date(row.created_at).toISOString() : "",
    createdBy: String(row?.created_by ?? ""),
    verifiedAt: row?.verified_at ? new Date(row.verified_at).toISOString() : "",
    verifiedBy: String(row?.verified_by ?? ""),
  };
}

function paymentStatementFromRow(row = {}) {
  return {
    id: String(row?.id ?? ""),
    siteId: String(row?.site_id ?? ""),
    batchId: String(row?.batch_id ?? ""),
    paymentMethodId: String(row?.payment_method_id ?? ""),
    paymentMethodName: String(row?.payment_method_name ?? ""),
    channel: normalizePaymentChannel(row?.channel),
    account: String(row?.account ?? ""),
    externalTransactionNo: String(row?.external_transaction_no ?? ""),
    occurredAt: String(row?.occurred_at ?? ""),
    amount: roundFinance(row?.amount),
    direction: row?.direction === "expense" ? "expense" : "income",
    payerName: String(row?.payer_name ?? ""),
    notes: String(row?.notes ?? ""),
    rawData: row?.raw_data && typeof row.raw_data === "object" ? row.raw_data : {},
    candidates: Array.isArray(row?.candidate_orders) ? row.candidate_orders : [],
    matchStatus: ["matched", "verified"].includes(String(row?.match_status ?? ""))
      ? String(row.match_status)
      : "unmatched",
    matchReason: String(row?.match_reason ?? ""),
    matchedOrderId: String(row?.matched_order_id ?? ""),
    matchedPaymentId: String(row?.matched_payment_id ?? ""),
    matchMethod: ["auto", "owner", "finance"].includes(String(row?.match_method ?? ""))
      ? String(row.match_method)
      : "",
    matchedAt: row?.matched_at ? new Date(row.matched_at).toISOString() : "",
    matchedBy: String(row?.matched_by ?? ""),
    verifiedAt: row?.verified_at ? new Date(row.verified_at).toISOString() : "",
    verifiedBy: String(row?.verified_by ?? ""),
    createdAt: row?.created_at ? new Date(row.created_at).toISOString() : "",
  };
}

function statementImportBatchFromRow(row = {}) {
  return {
    id: String(row?.id ?? ""),
    siteId: String(row?.site_id ?? ""),
    paymentMethodId: String(row?.payment_method_id ?? ""),
    paymentMethodName: String(row?.payment_method_name ?? ""),
    channel: normalizePaymentChannel(row?.channel),
    account: String(row?.account ?? ""),
    fileName: String(row?.file_name ?? ""),
    importedAt: row?.imported_at ? new Date(row.imported_at).toISOString() : "",
    importedBy: String(row?.imported_by ?? ""),
    rowCount: Number(row?.row_count ?? 0),
    matchedCount: Number(row?.matched_count ?? 0),
    unmatchedCount: Number(row?.unmatched_count ?? 0),
    duplicateCount: Number(row?.duplicate_count ?? 0),
    totals: row?.totals && typeof row.totals === "object" ? row.totals : {},
  };
}

function financeMatchingOrderProfiles(state = {}) {
  const customers = new Map((Array.isArray(state.customers) ? state.customers : [])
    .map((customer) => [String(customer?.id ?? ""), customer]));
  const shipments = Array.isArray(state.shipments) ? state.shipments : [];
  return (Array.isArray(state.orders) ? state.orders : [])
    .filter((order) => !isPlatformOrderSource(order?.source))
    .map((order) => {
      const receivable = order?.status === "cancelled" ? 0 : calcRegisteredAmountDueForOrder(order, shipments);
      // Pending evidence already records a collection on legacy orders too.
      // Explicit proof/payment links are de-duplicated by the shared cash rules.
      const matchingOutstanding = roundFinance(receivable - registeredOrderCashSummary(order).netRecorded);
      return {
        id: String(order?.id ?? ""),
        orderNo: String(order?.orderNo ?? ""),
        customerName: String(customers.get(String(order?.customerId ?? ""))?.name ?? ""),
        contactPerson: String(order?.contactPerson ?? ""),
        paymentChannel: normalizePaymentChannel(order?.paymentChannel),
        paymentAccount: String(order?.paymentAccount ?? ""),
        ...(usesOrderCashier(order) ? { orderFormSchemaVersion: 4, source: order.source } : {}),
        receivable: roundFinance(receivable),
        matchingOutstanding,
        proofReceipts: linkablePaymentProofPayments(order),
        date: String(order?.date ?? ""),
        createdAt: String(order?.createdAt ?? ""),
        status: String(order?.status ?? ""),
        pendingRefunds: (Array.isArray(order?.payments) ? order.payments : []).filter((payment) =>
          payment?.type === "refund" &&
          paymentVerificationStatus(payment) === "pending" &&
          !String(payment?.statementId ?? "").trim() &&
          (usesOrderCashier(order) || (normalizePaymentChannel(payment?.channel ?? order?.paymentChannel) === normalizePaymentChannel(order?.paymentChannel) &&
          String(payment?.account ?? order?.paymentAccount ?? "").trim() === String(order?.paymentAccount ?? "").trim()))
        ).map((payment) => ({ id: String(payment?.id ?? ""), amount: roundFinance(payment?.amount), channel: payment.channel ?? order.paymentChannel, account: payment.account ?? order.paymentAccount })),
      };
    });
}

function statementPaymentRecord(statement = {}, order = {}, method = "finance", actor = "system") {
  return normalizePaymentRecord({
    id: uid("pay"),
    time: String(statement?.occurredAt ?? nowDatetimeInChina()),
    type: "balance",
    amount: statement?.amount,
    paymentMethodId: String(statement?.paymentMethodId ?? order?.paymentMethodId ?? ""),
    paymentMethodName: String(statement?.paymentMethodName ?? order?.paymentMethodName ?? ""),
    channel: statement?.channel,
    account: statement?.account,
    externalTransactionNo: statement?.externalTransactionNo,
    statementId: String(statement?.id ?? ""),
    matchMethod: method,
    verificationStatus: "pending",
    recordSource: "statement",
    recordedBy: actor,
    notes: [
      statement?.payerName ? `付款方：${statement.payerName}` : "",
      statement?.notes,
      method === "auto" ? "账单自动匹配" : method === "owner" ? "订单负责人认领" : "财务关联",
    ].filter(Boolean).join("；"),
    proof: [],
  });
}

function linkStatementToStateOrder(state = {}, statement = {}, orderId = "", method = "finance", actor = "system", existingPaymentId = "") {
  if (!['income', 'expense'].includes(String(statement?.direction ?? ""))) throw new Error("无法识别账单流水方向");
  const orders = Array.isArray(state.orders) ? state.orders : [];
  const currentOrder = orders.find((order) => String(order?.id ?? "") === String(orderId ?? ""));
  if (!currentOrder) throw new Error("系统订单不存在，请刷新后重试");
  if (currentOrder.status === "cancelled") throw new Error("已取消订单不能认领收款");
  if (isPlatformOrderSource(currentOrder.source)) throw new Error("平台订单应通过平台订单编号对账");
  if (usesOrderCashier(currentOrder) ? !cashierMethodAllowedForOrder(statement, currentOrder) :
      normalizePaymentChannel(currentOrder.paymentChannel) !== normalizePaymentChannel(statement.channel) ||
      String(currentOrder.paymentAccount ?? "").trim() !== String(statement.account ?? "").trim()) {
    throw new Error("该流水与订单付款渠道或收款账户不一致");
  }
  const duplicate = orders.some((order) => (Array.isArray(order?.payments) ? order.payments : [])
    .some((payment) => String(payment?.statementId ?? "") === String(statement?.id ?? "")));
  if (duplicate) throw new Error("该账单流水已经关联订单");
  if (statement.direction === "income") {
    const proofPaymentIds = new Set(paymentClaims(currentOrder).filter(claim => claim.status === "approved").map(claim => claim.paymentId));
    const proofReceipts = (currentOrder.payments ?? []).filter(payment => !isStoredValuePayment(payment) && proofPaymentIds.has(payment.id) && !payment.statementId &&
      Math.abs(Number(payment.amount) - Number(statement.amount)) <= 0.005 && payment.channel === statement.channel && String(payment.account || "").trim() === String(statement.account || "").trim());
    const exact = proofReceipts.filter(payment => String(payment.externalTransactionNo || "").trim() && String(payment.externalTransactionNo).trim() === String(statement.externalTransactionNo || "").trim());
    const selected = existingPaymentId ? proofReceipts.find(payment => payment.id === existingPaymentId) : exact.length === 1 ? exact[0] : null;
    if (existingPaymentId && !selected) throw httpError(409, "选择的已核验收款不存在、已绑定银行流水或金额渠道账户不一致，请重新核对", "PAYMENT_PROOF_STATEMENT_MISMATCH");
    if (selected) {
      const payment = { ...selected, statementId: statement.id, matchMethod: method,
        externalTransactionNo: selected.externalTransactionNo || statement.externalTransactionNo };
      const nextOrder = { ...currentOrder, payments: currentOrder.payments.map(item => item.id === payment.id ? payment : item) };
      return { order: nextOrder, payment, state: { ...state, orders: orders.map(order => order.id === nextOrder.id ? nextOrder : order) } };
    }
    if (proofReceipts.length) throw httpError(409, "订单已有同金额付款凭证核验收款，请联系财务核对原收款与银行流水，不能再次入账", "PAYMENT_PROOF_STATEMENT_OVERLAP");
    const remaining = calcRegisteredAmountDueForOrder(currentOrder, state.shipments) - registeredOrderCashSummary(currentOrder).netRecorded;
    if (Number(statement.amount) - remaining > 0.005) throw httpError(409, "本次关联会超过剩余应收，已登记收款和待核验凭证均已计入；请核验或关联原收款，避免重复入账", "PAYMENT_PROOF_STATEMENT_OVERLAP");
  }
  if (statement.direction === "expense") {
    const refund = (Array.isArray(currentOrder.payments) ? currentOrder.payments : []).find((payment) =>
      payment?.type === "refund" &&
      paymentVerificationStatus(payment) === "pending" &&
      !String(payment?.statementId ?? "").trim() &&
      Math.abs(Number(payment?.amount ?? 0) - Number(statement?.amount ?? 0)) <= 0.01 &&
      normalizePaymentChannel(payment?.channel ?? currentOrder.paymentChannel) === normalizePaymentChannel(statement.channel) &&
      String(payment?.account ?? currentOrder.paymentAccount ?? "").trim() === String(statement.account ?? "").trim()
    );
    if (!refund) throw new Error("该订单没有同渠道、同账户、同金额的待核销退款");
    const payment = normalizePaymentRecord({
      ...refund,
      statementOriginal: {
        time: refund.time,
        externalTransactionNo: refund.externalTransactionNo,
        recordSource: refund.recordSource,
        notes: refund.notes,
      },
      time: String(statement?.occurredAt ?? refund.time),
      externalTransactionNo: String(statement?.externalTransactionNo ?? ""),
      statementId: String(statement?.id ?? ""),
      matchMethod: method,
      recordSource: "statement",
      notes: [refund.notes, statement?.notes, method === "auto" ? "退款账单自动匹配" : "财务关联退款流水"].filter(Boolean).join("；"),
    });
    const nextOrder = {
      ...currentOrder,
      payments: (Array.isArray(currentOrder.payments) ? currentOrder.payments : [])
        .map((item) => String(item?.id ?? "") === payment.id ? payment : item),
    };
    return {
      order: nextOrder,
      payment,
      state: {
        ...state,
        orders: orders.map((order) => String(order?.id ?? "") === String(orderId ?? "") ? nextOrder : order),
      },
    };
  }
  const payment = statementPaymentRecord(statement, currentOrder, method, actor);
  if (hasShippingSettlement(currentOrder)) {
    const allocation = validateShippingReceipt(currentOrder, state.shipments, payment.amount, "order");
    if (allocation) payment.shippingAmount = allocation.shippingAmount;
  }
  const nextOrder = {
    ...currentOrder,
    payments: [...(Array.isArray(currentOrder.payments) ? currentOrder.payments : []), payment],
  };
  return {
    order: nextOrder,
    payment,
    state: {
      ...state,
      orders: orders.map((order) => String(order?.id ?? "") === String(orderId ?? "") ? nextOrder : order),
    },
  };
}

function financeOrderLookup(orders = []) {
  const lookup = new Map();
  for (const order of orders) {
    if (String(order?.source ?? "").trim() !== "平台下单") continue;
    const externalOrderNo = normalizeExternalOrderNo(order?.douyinOrderNo);
    if (externalOrderNo && !lookup.has(externalOrderNo)) lookup.set(externalOrderNo, order);
  }
  return lookup;
}

async function refreshFinanceBatchMatchCounts(client, state = {}, siteId = DEFAULT_SITE_ID) {
  const scopedOrders = siteFilteredState(state, siteId).orders ?? [];
  const orderLookup = financeOrderLookup(scopedOrders);
  const { rows } = await client.query(
    `SELECT batch_id, external_order_no
     FROM finance_platform_settlements
     WHERE state_id = $1 AND site_id = $2 AND platform = 'douyin'`,
    [stateId, siteId]
  );
  const counts = new Map();
  for (const row of rows) {
    const batchId = String(row?.batch_id ?? "");
    if (!batchId) continue;
    const current = counts.get(batchId) ?? { total: 0, matched: 0 };
    current.total += 1;
    if (orderLookup.has(normalizeExternalOrderNo(row?.external_order_no))) current.matched += 1;
    counts.set(batchId, current);
  }
  for (const [batchId, count] of counts.entries()) {
    await client.query(
      `UPDATE finance_import_batches
       SET matched_count = $3, unmatched_count = $4
       WHERE id = $1 AND state_id = $2`,
      [batchId, stateId, count.matched, Math.max(0, count.total - count.matched)]
    );
  }
}

async function refreshStatementBatchMatchCounts(client, batchId = "") {
  const id = String(batchId ?? "").trim();
  if (!id) return;
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE match_status IN ('matched', 'verified'))::int AS matched
     FROM finance_payment_statements
     WHERE state_id = $1 AND batch_id = $2`,
    [stateId, id]
  );
  const total = Number(rows[0]?.total ?? 0);
  const matched = Number(rows[0]?.matched ?? 0);
  await client.query(
    `UPDATE finance_statement_import_batches
     SET matched_count = $3, unmatched_count = $4
     WHERE id = $1 AND state_id = $2`,
    [id, stateId, matched, Math.max(0, total - matched)]
  );
}

function buildFinanceOverview(
  state = {},
  settlementRows = [],
  batchRows = [],
  transferRows = [],
  statementRows = [],
  statementBatchRows = [],
  commissionsByOrder = new Map(),
) {
  const orders = Array.isArray(state.orders) ? state.orders : [];
  const shipments = Array.isArray(state.shipments) ? state.shipments : [];
  const customers = new Map((Array.isArray(state.customers) ? state.customers : [])
    .map((customer) => [String(customer?.id ?? ""), customer]));
  const products = new Map((Array.isArray(state.products) ? state.products : [])
    .map((product) => [String(product?.id ?? ""), product]));
  const stockItems = new Map((Array.isArray(state.stock) ? state.stock : [])
    .map((item) => [String(item?.id ?? ""), item]));
  const settlements = settlementRows.map(settlementRecordFromRow);
  const settlementsByExternalOrderNo = new Map();
  for (const settlement of settlements) {
    const key = normalizeExternalOrderNo(settlement.externalOrderNo);
    if (!key) continue;
    settlementsByExternalOrderNo.set(key, [
      ...(settlementsByExternalOrderNo.get(key) ?? []),
      settlement,
    ]);
  }

  const orderRows = orders.map((order) => {
    const platformOrderNo = platformOrderNoForOrder(order);
    const externalOrderNo = String(order?.source ?? "").trim() === "平台下单"
      ? normalizeExternalOrderNo(order?.douyinOrderNo)
      : "";
    const platformSettlements = externalOrderNo
      ? settlementsByExternalOrderNo.get(externalOrderNo) ?? []
      : [];
    const paymentTotals = financePaymentTotals(order);
    const platformIncome = roundFinance(platformSettlements.reduce(
      (sum, settlement) => sum + Number(settlement?.incomeTotal ?? 0),
      0
    ));
    const platformRefund = roundFinance(platformSettlements.reduce(
      (sum, settlement) => sum + Math.abs(Number(settlement?.preSettlementRefund ?? 0)),
      0
    ));
    const platformFees = roundFinance(platformSettlements.reduce(
      (sum, settlement) => sum + Math.abs(Number(settlement?.expenseTotal ?? 0)),
      0
    ));
    const netSettlement = roundFinance(platformSettlements.reduce(
      (sum, settlement) => sum + Number(settlement?.settlementAmount ?? 0),
      0
    ));
    const hasPlatformSettlement = platformSettlements.length > 0;
    const received = hasPlatformSettlement ? platformIncome : roundFinance(paymentTotals.received);
    const refunded = hasPlatformSettlement ? platformRefund : roundFinance(paymentTotals.refunded);
    const recognizedNet = hasPlatformSettlement
      ? platformIncome
      : roundFinance(paymentTotals.received - paymentTotals.refunded);
    const feeBreakdown = orderSettlementFees(order, shipments, { hasPlatformSettlement });
    const cancellationAdjustment = order?.status === "cancelled"
      ? roundFinance(-feeBreakdown.calculatedReceivable)
      : 0;
    const receivable = order?.status === "cancelled" ? 0 : feeBreakdown.calculatedReceivable;
    const balance = roundFinance(receivable - recognizedNet);
    const commission = commissionsByOrder.get(String(order?.id ?? "")) ?? {};
    const customer = customers.get(String(order?.customerId ?? ""));
    const items = (Array.isArray(order?.items) ? order.items : []).map((item) => {
      const stockItem = stockItems.get(String(item?.stockItemId ?? ""));
      const product = products.get(String(item?.productId ?? stockItem?.productId ?? ""));
      return {
        stockItemId: String(item?.stockItemId ?? ""),
        fishCode: String(item?.fishCode ?? stockItem?.code ?? ""),
        productName: String(product?.name ?? "商品已删除"),
        size: String(product?.size ?? ""),
        origin: String(product?.origin ?? ""),
        price: roundFinance(item?.price),
        minReturnPrice: roundFinance(item?.minReturnPrice),
        minReturnPriceExempt: item?.minReturnPriceExempt === true,
        inventoryRemoved: Boolean(item?.inventoryRemovedAt) || !stockItem,
      };
    });
    return {
      id: String(order?.id ?? ""),
      siteId: normalizeSiteId(order?.siteId),
      orderNo: String(order?.orderNo ?? ""),
      douyinOrderNo: externalOrderNo,
      platformOrderNo,
      date: String(order?.date ?? ""),
      orderStatus: String(order?.status ?? ""),
      source: String(order?.source ?? ""),
      customerName: String(customer?.name ?? (platformOrderNo ? `${orderSourceLabel(order?.source)}客户` : "未关联客户")),
      contactPerson: String(order?.contactPerson ?? ""),
      logisticsStatus: orderLogisticsStatusForFinance(order, shipments),
      financeStatus: financeStatusLabel(order, balance, received, hasPlatformSettlement, paymentTotals.pendingCount),
      paymentMethodId: String(order?.paymentMethodId ?? ""),
      paymentMethodName: String(order?.paymentMethodName ?? ""),
      paymentChannel: normalizePaymentChannel(order?.paymentChannel),
      paymentAccount: String(order?.paymentAccount ?? ""),
      paymentReference: String(order?.paymentReference ?? ""),
      receivable,
      ...feeBreakdown,
      cancellationAdjustment,
      received,
      refunded,
      pendingReceived: roundFinance(paymentTotals.pendingReceived),
      pendingRefunded: roundFinance(paymentTotals.pendingRefunded),
      pendingPaymentCount: paymentTotals.pendingCount,
      balance,
      platformIncome,
      platformFees,
      netSettlement,
      settlementCount: platformSettlements.length,
      ...commission,
      items,
      paymentCorrections: Array.isArray(order?.paymentCorrections) ? order.paymentCorrections : [],
      payments: (Array.isArray(order?.payments) ? order.payments : []).map((payment) => ({
        ...paymentCorrectionCapabilities(order, payment, calcAmountDueForOrder(order, shipments)),
        paymentProofClaimId: String(payment?.paymentProofClaimId ?? ""),
        receiptProofState: receiptPaymentProofState(order, payment),
        id: String(payment?.id ?? ""),
        time: String(payment?.time ?? ""),
        type: String(payment?.type ?? "other"),
        amount: roundFinance(payment?.amount),
        paymentMethodId: String(payment?.paymentMethodId ?? ""),
        paymentMethodName: String(payment?.paymentMethodName ?? ""),
        channel: isStoredValuePayment(payment) ? "stored_value" : normalizePaymentChannel(payment?.channel),
        ...(isStoredValuePayment(payment) ? { storedValueRequestId: payment.storedValueRequestId } : {}),
        account: String(payment?.account ?? ""),
        externalTransactionNo: String(payment?.externalTransactionNo ?? ""),
        statementId: String(payment?.statementId ?? ""),
        matchMethod: ["auto", "owner", "finance"].includes(String(payment?.matchMethod ?? ""))
          ? String(payment.matchMethod)
          : "",
        verificationStatus: paymentVerificationStatus(payment),
        recordSource: ["order", "finance", "platform", "statement", "stored_value"].includes(String(payment?.recordSource ?? ""))
          ? String(payment.recordSource)
          : "finance",
        refundMethod: payment?.type === "refund"
          ? ["platform", "account"].includes(String(payment?.refundMethod ?? ""))
            ? String(payment.refundMethod)
            : refundMethodForChannel(payment?.channel)
          : undefined,
        recordedBy: String(payment?.recordedBy ?? ""),
        verifiedAt: String(payment?.verifiedAt ?? ""),
        verifiedBy: String(payment?.verifiedBy ?? ""),
        proof: Array.isArray(payment?.proof) ? payment.proof : [],
        notes: String(payment?.notes ?? ""),
      })),
    };
  });

  const orderLookup = financeOrderLookup(orders);
  const reconciliationRows = [...settlementsByExternalOrderNo.entries()]
    .map(([externalOrderNo, records]) => {
      const matchedOrder = orderLookup.get(externalOrderNo);
      const incomeTotal = roundFinance(records.reduce((sum, item) => sum + Number(item?.incomeTotal ?? 0), 0));
      const orderTotal = roundFinance(records.reduce((sum, item) => sum + Number(item?.orderTotal ?? 0), 0));
      const refundTotal = roundFinance(records.reduce(
        (sum, item) => sum + Math.abs(Number(item?.preSettlementRefund ?? 0)),
        0
      ));
      const platformFees = roundFinance(records.reduce(
        (sum, item) => sum + Math.abs(Number(item?.expenseTotal ?? 0)),
        0
      ));
      const settlementAmount = roundFinance(records.reduce(
        (sum, item) => sum + Number(item?.settlementAmount ?? 0),
        0
      ));
      const systemReceivable = matchedOrder
        ? matchedOrder?.status === "cancelled"
          ? 0
          : orderSettlementFees(matchedOrder, shipments, { hasPlatformSettlement: true }).calculatedReceivable
        : null;
      const difference = systemReceivable == null ? null : roundFinance(systemReceivable - incomeTotal);
      return {
        externalOrderNo,
        internalOrderId: matchedOrder ? String(matchedOrder.id ?? "") : "",
        internalOrderNo: matchedOrder ? String(matchedOrder.orderNo ?? "") : "",
        contactPerson: matchedOrder ? String(matchedOrder.contactPerson ?? "") : "",
        settlementTime: records.map((item) => String(item?.settlementTime ?? "")).sort().at(-1) ?? "",
        productName: [...new Set(records.map((item) => String(item?.productName ?? "")).filter(Boolean))].join("、"),
        settlementCount: records.length,
        orderTotal,
        incomeTotal,
        refundTotal,
        platformFees,
        settlementAmount,
        systemReceivable,
        difference,
        status: !matchedOrder ? "未匹配" : Math.abs(difference ?? 0) <= 0.01 ? "已匹配" : "有差异",
        formulaMatches: records.every((item) => item?.formulaMatches !== false),
      };
    })
    .sort((left, right) => String(right.settlementTime).localeCompare(String(left.settlementTime)));

  const transactions = orderRows.flatMap((order) =>
    order.payments.map((payment) => ({
      ...payment,
      orderId: order.id,
      orderNo: order.orderNo,
      customerName: order.customerName,
      contactPerson: order.contactPerson,
      source: order.source,
    }))
  ).sort((left, right) => String(right.time).localeCompare(String(left.time)));
  const orderRowsById = new Map(orderRows.map((order) => [order.id, order]));
  const statementProfiles = financeMatchingOrderProfiles(state);
  const statements = statementRows.map(paymentStatementFromRow).map((statement) => {
    const matchedOrder = orderRowsById.get(statement.matchedOrderId);
    return {
      ...statement,
      matchedOrderNo: matchedOrder?.orderNo ?? "",
      matchedCustomerName: matchedOrder?.customerName ?? "",
      matchedContactPerson: matchedOrder?.contactPerson ?? "",
      candidates: (statement.matchStatus === "unmatched" ? matchPaymentStatement(statement, statementProfiles).candidates : statement.candidates).map((candidate) => {
        const order = orderRowsById.get(String(candidate?.orderId ?? ""));
        return {
          ...candidate,
          orderNo: order?.orderNo ?? String(candidate?.orderNo ?? ""),
          customerName: order?.customerName ?? String(candidate?.customerName ?? ""),
          contactPerson: order?.contactPerson ?? String(candidate?.contactPerson ?? ""),
        };
      }),
    };
  });

  const settlementTotal = roundFinance(settlements.reduce(
    (sum, settlement) => sum + Number(settlement?.settlementAmount ?? 0),
    0
  ));
  const unmatchedSettlementCount = reconciliationRows.filter((row) => row.status === "未匹配").length;
  const manualActualInflow = roundFinance(orderRows
    .filter((order) => order.settlementCount === 0)
    .reduce((sum, order) => sum + order.received, 0));
  const manualRefunded = roundFinance(orderRows
    .filter((order) => order.settlementCount === 0)
    .reduce((sum, order) => sum + order.refunded, 0));
  const platformRefunded = roundFinance(settlements.reduce(
    (sum, settlement) => sum + Math.abs(Number(settlement?.preSettlementRefund ?? 0)),
    0
  ));
  const summary = {
    receivable: roundFinance(orderRows.reduce((sum, order) => sum + order.receivable, 0)),
    actualInflow: roundFinance(manualActualInflow + settlementTotal),
    refunded: roundFinance(manualRefunded + platformRefunded),
    platformFees: roundFinance(settlements.reduce(
      (sum, settlement) => sum + Math.abs(Number(settlement?.expenseTotal ?? 0)),
      0
    )),
    netSettlement: roundFinance(manualActualInflow - manualRefunded + settlementTotal),
    unreconciledOrders: orderRows.filter((order) =>
      order.financeStatus !== "已核销" && order.financeStatus !== "已取消"
    ).length,
    commissionTotal: roundFinance(orderRows.reduce((sum, order) => sum + Number(order.commissionAmount ?? 0), 0)),
    unmatchedSettlementCount,
    unmatchedStatementCount: statements.filter((statement) => statement.matchStatus === "unmatched").length,
  };

  return {
    settings: { commissionPolicyEffectiveDate: "2026-10-01" },
    summary,
    orders: orderRows.sort((left, right) =>
      String(right.date).localeCompare(String(left.date)) || String(right.orderNo).localeCompare(String(left.orderNo))
    ),
    transactions,
    reconciliations: reconciliationRows,
    importBatches: batchRows.map((row) => ({
      id: String(row?.id ?? ""),
      siteId: String(row?.site_id ?? ""),
      fileName: String(row?.file_name ?? ""),
      fileHash: String(row?.file_hash ?? ""),
      importedAt: row?.imported_at ? new Date(row.imported_at).toISOString() : "",
      importedBy: String(row?.imported_by ?? ""),
      rowCount: Number(row?.row_count ?? 0),
      matchedCount: Number(row?.matched_count ?? 0),
      unmatchedCount: Number(row?.unmatched_count ?? 0),
      duplicateCount: Number(row?.duplicate_count ?? 0),
      totals: row?.totals && typeof row.totals === "object" ? row.totals : {},
    })),
    transfers: transferRows.map(financeTransferFromRow),
    statements,
    statementImportBatches: statementBatchRows.map(statementImportBatchFromRow),
  };
}

function financeSiteScope(state = {}, account = {}, requestedSiteId = ALL_SITE_ID) {
  const visibleSiteIds = visibleSiteIdsForAccount(account, state);
  const requested = normalizeSiteScope(requestedSiteId || ALL_SITE_ID);
  if (requested !== ALL_SITE_ID && !visibleSiteIds.includes(requested)) {
    throw new Error("当前账户无权查看该场地财务数据");
  }
  const scopedState = requested === ALL_SITE_ID
    ? siteVisibilityFilteredState(state, account)
    : siteFilteredState(state, requested);
  return {
    requested,
    visibleSiteIds,
    siteIds: requested === ALL_SITE_ID ? visibleSiteIds : [requested],
    state: scopedState,
  };
}

function orderPermissionAllowedForAccount(account = {}, action = "update") {
  return hasModulePermission(account, "orders", action);
}

function requireOrderPermissionForAuth(req, action = "update") {
  if (!orderPermissionAllowedForAccount(req.auth?.account, action)) {
    throw new Error("当前账号没有订单模块的操作权限");
  }
}

function refreshLockedMutationAuth(req, state = {}, {
  code = "ACCOUNT_CHANGED",
  message = "当前账号权限已变化，请重新登录后重试",
} = {}) {
  const matches = (Array.isArray(state.personnel) ? state.personnel : []).filter((account) =>
    String(account?.username ?? "") === req.auth?.user?.username);
  const account = matches.length === 1 ? matches[0] : null;
  if (!account || !isPersonnelAccountEnabled(account) ||
      String(account.id ?? "") !== String(req.auth?.account?.id ?? "") ||
      sessionVersionForAccount(account) !== sessionVersionForAccount(req.auth?.account) ||
      normalizeAccountRole(account.accessRole) !== req.auth?.user?.role) {
    throw httpError(403, message, code);
  }
  req.auth = { ...req.auth, account };
  return account;
}

function refreshLockedOrderMutationAuth(req, state = {}) {
  return refreshLockedMutationAuth(req, state, { code: "ORDER_ACCOUNT_CHANGED" });
}

function refreshLockedMaintenanceMutationAuth(req, state = {}) {
  return refreshLockedMutationAuth(req, state, { code: "MAINTENANCE_ACCOUNT_CHANGED" });
}

function commissionCurrentMonth(now = new Date()) {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

// Reconcile under the same row lock used by financial mutations. Only this
// private key is written, preserving orders and the rest of the application.
async function loadReconciledCommissions(req, authorize = () => {}, includeFinanceState = false) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(includeFinanceState
      ? "SELECT data FROM app_state WHERE id = $1 FOR UPDATE"
      : `SELECT data -> 'orders' AS orders, data -> 'shipments' AS shipments,
                data -> 'personnel' AS personnel, data -> 'customers' AS customers,
                data -> 'commissionLedgerV1' AS "commissionLedgerV1"
         FROM app_state WHERE id = $1 FOR UPDATE`, [stateId]);
    const state = normalizePickupShipmentsForState((includeFinanceState ? rows[0]?.data : rows[0]) ?? {});
    refreshLockedOrderMutationAuth(req, state);
    authorize();
    const settlements = await client.query(
      `SELECT data, batch_id, created_at, site_id
       FROM finance_platform_settlements WHERE state_id = $1
       ORDER BY settlement_time, created_at`, [stateId]
    );
    const now = new Date();
    const result = reconcileCommissionLedger(state, settlements.rows, now);
    if (result.changed) {
      await client.query("UPDATE app_state SET data = jsonb_set(data, '{commissionLedgerV1}', $2::jsonb, true), updated_at = now() WHERE id = $1", [
        stateId, JSON.stringify(result.ledger),
      ]);
    }
    await client.query("COMMIT");
    return { ...result, state, month: commissionCurrentMonth(now) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// Capture both sides of a financial edit in its existing transaction. This
// makes journal creation independent of whether anyone opens the homepage.
async function commissionStateForMutation(client, before, after) {
  const captured = preserveOrderSalesSnapshots(before, after, nowDatetimeInChina());
  // Routes also return their nextOrder object. Fill the same objects before
  // persisting so a response cannot immediately become a stale snapshot client.
  for (let index = 0; index < (after.orders ?? []).length; index += 1) {
    if (captured.orders[index] === after.orders[index]) continue;
    for (const key of ORDER_SALES_METADATA_FIELDS) {
      if (captured.orders[index]?.[key] !== undefined) after.orders[index][key] = captured.orders[index][key];
    }
  }
  after = closeEndedOrderOwnerAssignments(before, after);
  return { ...after, commissionLedgerV1: await commissionJournalForOrders(client, before, after) };
}

async function commissionJournalForOrders(client, before, after) {
  const { rows } = await client.query(
    `SELECT data, batch_id, created_at, site_id FROM finance_platform_settlements
     WHERE state_id = $1 ORDER BY settlement_time, created_at`, [stateId]
  );
  const now = new Date();
  const initial = reconcileCommissionLedger(before, rows, now, { ledgerOnly: true });
  if (!initial.changed && sameCommissionInputs(before, after, rows)) return initial.ledger;
  const previousShipments = shipmentLookup(before.shipments);
  const nextShipments = after.shipments === before.shipments ? previousShipments : shipmentLookup(after.shipments);
  const previousOrders = new Map((before.orders ?? []).map((order) => [order.id, order]));
  const repricedOrders = (after.orders ?? []).filter((order) => {
    const previous = previousOrders.get(order.id);
    if (!previous || (previous === order && previousShipments === nextShipments)) return false;
    const prices = new Map((previous.items ?? []).map((item) => [item.stockItemId, Number(item.price)]));
    // Removing a returned item is NOT a price correction: its pending refund
    // must wait for verification. Explicit price/fee corrections are different.
    return ["discount", "packagingFee", "shippingFee", "shippingFeeMode"].some((key) => String(previous[key] ?? "") !== String(order[key] ?? "")) ||
      (order.items ?? []).some((item) => prices.has(item.stockItemId) && prices.get(item.stockItemId) !== Number(item.price)) ||
      getBillableShippingFeeForOrder(previous, previousShipments(previous.id)) !== getBillableShippingFeeForOrder(order, nextShipments(order.id));
  }).map((order) => order.id);
  const journal = repricedOrders.length ? invalidateCommissionAllocations(initial.ledger, repricedOrders) : initial.ledger;
  const updated = reconcileCommissionLedger({ ...after, commissionLedgerV1: journal }, rows, now, { ledgerOnly: true });
  return updated.ledger;
}

function normalizeStockLookupCode(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[－–—]/g, "-")
    .replace(/\s+/g, "")
    .replace(/[-_]/g, "");
}

function stockMatchesLookupCode(stockItem = {}, lookupCode = "") {
  const code = normalizeStockLookupCode(lookupCode);
  if (!code) return false;
  return [stockItem?.code, stockItem?.id]
    .map(normalizeStockLookupCode)
    .filter(Boolean)
    .some((token) => token === code);
}

function findOrderStockItemByInput(state = {}, input = {}, visibleSiteIds) {
  const rawStockId = String(input.stockItemId ?? "").trim();
  const rawLookupCode = String(input.fishCode ?? input.code ?? rawStockId).trim();
  if (!rawStockId && !rawLookupCode) throw new Error("Order item stockItemId is required");

  const stock = Array.isArray(state.stock) ? state.stock : [];
  const byId = rawStockId
    ? stock.find((item) => String(item?.id ?? "") === rawStockId)
    : undefined;
  if (byId) return byId;

  const codeMatches = rawLookupCode
    ? stock.filter((item) => stockMatchesLookupCode(item, rawLookupCode) && stockMatchesAnyVisibleSite(state, item, visibleSiteIds))
    : [];
  if (codeMatches.length === 0) {
    throw new Error(`库存鱼不存在或已被删除：${rawLookupCode || rawStockId}`);
  }

  if (codeMatches.length > 1) {
    throw new Error(`鱼编号「${rawLookupCode}」对应 ${codeMatches.length} 条库存鱼，请从搜索结果中点选具体鱼`);
  }
  return codeMatches[0];
}

function normalizeOrderItemInput(state = {}, input = {}, options = {}) {
  const { visibleSiteIds, stockInOtherOrders, stockInShipments, shippedIds } = options;
  const selected = findOrderStockItemByInput(state, input, visibleSiteIds);
  const stockId = String(selected?.id ?? "").trim();
  // Capture the physical site under the order write lock. Neither the active
  // site nor an item field supplied by the client establishes a sale's site.
  const { stock: stockItem, siteId: saleSiteId } = resolveOrderFulfillmentStock(state, stockId, { visibleSiteIds });
  if (stockItem.sold || stockInOtherOrders.has(stockId)) throw new Error("所选鱼已被其他订单占用，请刷新后重选");
  if (stockInShipments.has(stockId)) throw new Error("所选鱼已出库或发货，不能再次加入订单");
  if (!isPhysicallyInTank(stockItem, shippedIds)) throw new Error("所选鱼已不在缸内，不能加入订单");

  const productId = String(stockItem.productId ?? input.productId ?? "").trim();
  const product = findProductById(state, productId);
  const price = normalizeMoney(input.price ?? stockItem.basePrice, "Order item price");
  const minReturnPriceExempt = sickMinimumReturnExemption(stockItem);
  const care = normalizeOrderCareMemo(input.care);
  return {
    stockItemId: stockId,
    ...(care ? { care } : {}),
    saleSiteId,
    fishCode: String(stockItem?.code ?? "").trim(),
    productId,
    price,
    minReturnPrice: normalizeMinReturnPrice(input.minReturnPrice ?? product?.minReturnPrice ?? 0),
    ...(minReturnPriceExempt ? {
      minReturnPriceExempt: true,
      minReturnPriceExemptReason: "sick",
    } : {}),
    commissionRate: 0,
  };
}

function paymentMethodAllowedForOrderSource(method, source) {
  const requiredPlatformChannel = platformPaymentChannelForOrderSource(source);
  return requiredPlatformChannel
    ? method?.channel === requiredPlatformChannel
    : !isPlatformPaymentChannel(method?.channel);
}

// Called after validating customer uniqueness, under the app_state lock shared
// with profile edits and membership relinking. A tag alone never grants a waiver.
async function requireOrderMembership(client, state, order) {
  if (!order.customerId) return; // Platform order with a validated order number.
  const customer = order.source === "批发" ? state.customers.find(row => String(row?.id ?? "") === order.customerId) : undefined;
  if (orderExemptFromMembership(customer, order.source)) return;
  if (!await miniMemberships.isBoundForOrder(client, order.customerId)) {
    throw httpError(409, "该客户尚未绑定小程序，请完成小程序会员关联后再建单。", "ORDER_MINI_MEMBERSHIP_REQUIRED");
  }
}

function normalizeOrderMutationInput(state = {}, body = {}, currentOrder = null, { visibleSiteIds } = {}) {
  const incomingSiteId = body.siteId === ALL_SITE_ID ? DEFAULT_SITE_ID : body.siteId;
  const siteId = normalizeSiteId(incomingSiteId ?? currentOrder?.siteId);
  if (currentOrder && siteId !== normalizeSiteId(currentOrder.siteId)) {
    throw new Error("订单所属场地不能修改；如需调整，请取消原订单后在正确场地重新创建");
  }
  const date = String(body.date ?? currentOrder?.date ?? "").trim();
  if (!date) throw new Error("下单日期不能为空");
  if (date > todayInChina()) throw new Error("下单日期不能晚于今天");
  const hasSourceInput = Object.prototype.hasOwnProperty.call(body, "source");
  const source = String(body.source ?? currentOrder?.source ?? "").trim();
  if (!source && (!currentOrder || hasSourceInput)) throw new Error("请选择订单来源");
  if (source && !ORDER_SOURCE_VALUES.has(source)) throw new Error("请选择有效订单来源");
  const isPlatformOrder = isPlatformOrderSource(source);
  const isPickupOrder = source === "线下";
  // Older platform forms submit an empty customerId. Preserve a customer linked
  // through the dedicated approval flow instead of silently invalidating it.
  const requestedCustomerId = String((isPlatformOrder && currentOrder?.customerId && !String(body.customerId ?? "").trim())
    ? currentOrder.customerId : body.customerId ?? currentOrder?.customerId ?? "").trim();
  const customerExists = (Array.isArray(state.customers) ? state.customers : [])
    .filter((customer) => String(customer?.id ?? "") === requestedCustomerId).length === 1;
  if (!isPlatformOrder && (!requestedCustomerId || !customerExists)) throw new Error("请选择有效客户");
  if (requestedCustomerId && !customerExists) throw new Error("关联客户档案不存在或不唯一，请先核对客户资料");
  const customerId = requestedCustomerId;
  if (currentOrder?.payments?.some(isStoredValuePayment) && (customerId !== currentOrder.customerId || isPlatformOrder)) {
    throw httpError(409, "已抵扣储值的订单不能更换客户或改为平台结算", "STORED_VALUE_ORDER_LOCKED");
  }
  if (currentOrder?.voucher && (customerId !== currentOrder.customerId || isPlatformOrder)) {
    throw httpError(409, "已使用抵扣券的订单不能更换客户或改为平台结算", "ORDER_VOUCHER_LOCKED");
  }
  if ((body.voucherId !== undefined && (currentOrder || isPlatformOrder)) ||
      (body.voucher !== undefined && (!currentOrder || stableJson(body.voucher) !== stableJson(currentOrder.voucher))) ||
      ["voucherIds", "voucherAmount", "voucherDiscount", "vouchers"].some(key => Object.hasOwn(body, key))) {
    throw httpError(409, "每单限一张，仅可在创建订单时选择抵扣券，金额由系统核定", "ORDER_VOUCHER_LOCKED");
  }
  if (currentOrder) assertNewCustomerCustomerUnchanged(currentOrder, { customerId });
  assertOrderSalesMetadataUnchanged(currentOrder, body);
  assertOrderItemHistoryUnchanged(currentOrder, body, { partial: true });
  if (Object.prototype.hasOwnProperty.call(body, "paymentClaims")) assertPaymentClaimsUnchanged(currentOrder, body);
  if (Object.prototype.hasOwnProperty.call(body, "paymentCorrections")) assertPaymentCorrectionsUnchanged(currentOrder, body);
  const platformOrderNo = isPlatformOrder
    ? String(body.platformOrderNo ?? body.douyinOrderNo ?? platformOrderNoForOrder(currentOrder)).trim()
    : "";
  if (isPlatformOrder && !platformOrderNo) throw new Error(`请填写${platformOrderNoLabel(source)}`);
  if (isPlatformOrder) {
    const duplicateOrder = (Array.isArray(state.orders) ? state.orders : []).find((order) =>
      String(order?.id ?? "") !== String(currentOrder?.id ?? "") &&
      String(order?.source ?? "").trim() === source &&
      platformOrderNoForOrder(order).toLowerCase() === platformOrderNo.toLowerCase()
    );
    if (duplicateOrder) throw new Error(`${platformOrderNoLabel(source)}已存在：${platformOrderNo}`);
  }
  const sourceChanged = Boolean(currentOrder) && String(currentOrder?.source ?? "").trim() !== source;
  if (currentOrder && body.orderFormSchemaVersion === 4 && !usesOrderCashier(currentOrder)) {
    throw new Error("历史订单保留原收款流程，不能通过编辑切换版本");
  }
  if (currentOrder && Object.prototype.hasOwnProperty.call(body, "orderFormSchemaVersion") && usesOrderCashier(currentOrder) && body.orderFormSchemaVersion !== 4) {
    throw new Error("订单收款流程版本不能修改");
  }
  const useCashier = currentOrder ? usesOrderCashier(currentOrder) : body.orderFormSchemaVersion === 4;
  let paymentMethodId, paymentMethodName = "", paymentChannel, paymentAccount = "", paymentReference = "";
  if (useCashier) {
    for (const key of ["paymentMethodId", "paymentMethodName", "paymentChannel", "paymentAccount", "paymentReference"]) {
      if (Object.prototype.hasOwnProperty.call(body, key) && String(body[key] ?? "").trim() !== String(currentOrder?.[key] ?? "").trim()) {
        throw new Error("请在收银台为每笔收退款选择付款方式，订单资料不登记收款账户");
      }
    }
    if (sourceChanged && ((currentOrder.payments ?? []).length || paymentClaims(currentOrder).some(claim => claim.status !== "rejected") ||
        (state.shipments ?? []).some(shipment => shipment.orderId === currentOrder.id && shipmentBlocksInventory(shipment)))) {
      throw new Error("订单已有收款、付款凭证或出库记录，不能再修改订单来源");
    }
    paymentMethodId = currentOrder?.paymentMethodId;
    paymentMethodName = currentOrder?.paymentMethodName || "";
    paymentChannel = currentOrder?.paymentChannel;
    paymentAccount = currentOrder?.paymentAccount || "";
    paymentReference = currentOrder?.paymentReference || "";
  } else {
    const requestedPaymentMethodId = String(body.paymentMethodId ?? "").trim();
    const requestedPaymentChannel = isPlatformOrder
      ? platformPaymentChannelForOrderSource(source)
      : normalizePaymentChannel(body.paymentChannel ?? currentOrder?.paymentChannel);
    if ((body.paymentChannel ?? currentOrder?.paymentChannel) && !requestedPaymentChannel) {
      throw new Error("请选择有效付款方式");
    }
    if (!requestedPaymentMethodId && !requestedPaymentChannel) throw new Error("请选择付款方式");
    const currentPaymentMethodId = String(currentOrder?.paymentMethodId ?? "").trim();
    const currentPaymentMethodName = String(currentOrder?.paymentMethodName ?? "").trim();
    const currentPaymentChannel = normalizePaymentChannel(currentOrder?.paymentChannel);
    const currentPaymentAccount = String(currentOrder?.paymentAccount ?? "").trim();
    const preserveCurrentPayment = Boolean(currentOrder) &&
      !sourceChanged &&
      Boolean(currentPaymentChannel) &&
      Boolean(currentPaymentAccount) &&
      currentPaymentChannel === requestedPaymentChannel &&
      (!requestedPaymentMethodId || requestedPaymentMethodId === currentPaymentMethodId);
    const paymentMethod = preserveCurrentPayment
      ? null
      : configuredPaymentMethod(state.systemSettings, requestedPaymentMethodId || requestedPaymentChannel);
    if (!preserveCurrentPayment && !paymentMethod) {
      const selectorLabel = requestedPaymentChannel ? paymentChannelLabel(requestedPaymentChannel) : requestedPaymentMethodId;
      throw new Error(`付款方式「${selectorLabel}」未启用或未配置收款账户，请联系管理员处理`);
    }
    paymentChannel = preserveCurrentPayment ? currentPaymentChannel : paymentMethod.channel;
    if (!paymentMethodAllowedForOrderSource({ channel: paymentChannel }, source)) {
      throw new Error(isPlatformOrder
        ? `${orderSourceLabel(source)}订单只能选择${orderSourceLabel(source)}付款方式`
        : "非平台订单不能选择平台付款方式");
    }
    paymentMethodId = preserveCurrentPayment ? currentPaymentMethodId : paymentMethod.id;
    paymentMethodName = preserveCurrentPayment
      ? currentPaymentMethodName || paymentChannelLabel(currentPaymentChannel)
      : paymentMethod.name;
    paymentAccount = preserveCurrentPayment ? currentPaymentAccount : paymentMethod.account;
    paymentReference = String(currentOrder?.paymentReference ?? "").trim();
  }
  const shippingAddress = ["私域线上", "批发"].includes(source)
    ? String(body.shippingAddress ?? currentOrder?.shippingAddress ?? "").trim()
    : "";
  const plannedShipDate = isPickupOrder
    ? ""
    : String(body.plannedShipDate ?? currentOrder?.plannedShipDate ?? "").trim();
  if (!isPickupOrder && !plannedShipDate) throw new Error("请选择预计发货日期");
  if (plannedShipDate && plannedShipDate < date) throw new Error("预计发货日期不能早于下单日期");
  const requestedCarrier = isPickupOrder ? "" : String(body.plannedCarrier ?? currentOrder?.plannedCarrier ?? "").trim();
  const plannedCarrier = requestedCarrier
    ? resolveShippingCarrier(state.systemSettings, requestedCarrier, currentOrder?.plannedCarrier) : undefined;
  const contact = normalizeOrderContactPersonnel(state, body, currentOrder);
  const itemsInput = Array.isArray(body.items) ? body.items : [];
  if (itemsInput.length === 0) throw new Error("请至少添加一条商品");
  const itemIds = itemsInput.map((item) => String(item?.stockItemId ?? "").trim()).filter(Boolean);
  if (new Set(itemIds).size !== itemIds.length) throw new Error("订单内不能重复选择同一条鱼");
  const currentItemIds = new Set((Array.isArray(currentOrder?.items) ? currentOrder.items : [])
    .map((item) => String(item?.stockItemId ?? ""))
    .filter(Boolean));
  let selection;
  const items = itemsInput.map((item) => {
    const stockId = String(item?.stockItemId ?? "").trim();
    if (!currentItemIds.has(stockId)) {
      selection ??= {
        visibleSiteIds,
        stockInOtherOrders: orderActiveStockIds(state, currentOrder?.id ?? ""),
        stockInShipments: shipmentActiveStockIds(state),
        shippedIds: shippedOutStockIds(state),
      };
      const added = normalizeOrderItemInput(state, item, selection);
      // Reinstating a previously removed line restores the existing sale.
      const prior = currentOrder?.salesAmountCurrent?.itemPrices?.find(row => row.stockItemId === added.stockItemId);
      if (prior) added.saleSiteId = prior.saleSiteId || normalizeSiteId(currentOrder.siteId);
      return added;
    }
    const matchingStock = (Array.isArray(state.stock) ? state.stock : [])
      .filter((stock) => String(stock?.id ?? "") === stockId);
    if (matchingStock.length > 1) throw new Error(`库存鱼 ID 不唯一，订单暂不能修改：${stockId}`);
    const stockItem = matchingStock[0];
    const existingItem = (Array.isArray(currentOrder?.items) ? currentOrder.items : [])
      .find((orderItem) => String(orderItem?.stockItemId ?? "") === stockId);
    if (!stockItem && !existingItem) throw new Error(`库存鱼不存在或已被删除：${stockId}`);
    if (stockItem && orderItemKeepsInventory(existingItem)) {
      // A sold fish may have moved after the order was placed. Retaining that
      // exact existing line must not require changing the order's ownership.
      // Adding another fish still goes through normalizeOrderItemInput above.
      resolveOrderFulfillmentStock(state, stockId, { visibleSiteIds, allowDispatched: true });
    }
    const productId = String(stockItem?.productId ?? existingItem?.productId ?? item?.productId ?? "").trim();
    const product = findProductById(state, productId);
    const inventoryRemovedAt = String(existingItem?.inventoryRemovedAt ?? "").trim();
    const inventoryRemovedBy = String(existingItem?.inventoryRemovedBy ?? "").trim();
    const fishCode = String(stockItem?.code ?? existingItem?.fishCode ?? item?.fishCode ?? "").trim();
    const minReturnPriceExempt = sickMinimumReturnExemption(stockItem, existingItem);
    return {
      stockItemId: stockId,
      ...(existingItem?.saleSiteId ? { saleSiteId: existingItem.saleSiteId } : {}),
      ...(existingItem?.saleStockItemId ? { saleStockItemId: existingItem.saleStockItemId } : {}),
      ...(existingItem?.care ? { care: existingItem.care } : {}),
      ...(fishCode ? { fishCode } : {}),
      productId,
      price: normalizeMoney(item.price ?? existingItem?.price, "Order item price"),
      minReturnPrice: normalizeMinReturnPrice(item.minReturnPrice ?? existingItem?.minReturnPrice ?? product?.minReturnPrice ?? 0),
      ...(minReturnPriceExempt ? {
        minReturnPriceExempt: true,
        minReturnPriceExemptReason: "sick",
      } : {}),
      commissionRate: 0,
      ...(inventoryRemovedAt ? { inventoryRemovedAt } : {}),
      ...(inventoryRemovedBy ? { inventoryRemovedBy } : {}),
    };
  });
  const normalizedItemIds = items.map((item) => String(item?.stockItemId ?? "")).filter(Boolean);
  if (new Set(normalizedItemIds).size !== normalizedItemIds.length) {
    throw new Error("订单内不能重复选择同一条鱼");
  }
  const requestedShippingFeeMode = body.shippingFeeMode ?? currentOrder?.shippingFeeMode;
  if (!isPickupOrder && requestedShippingFeeMode != null && !["collect", "prepaid", "free"].includes(String(requestedShippingFeeMode))) {
    throw new Error("请选择有效运费方式");
  }
  const shippingFeeMode = normalizeShippingFeeMode(requestedShippingFeeMode, source);
  if (
    currentOrder &&
    shippingFeeMode !== normalizeShippingFeeMode(currentOrder.shippingFeeMode, currentOrder.source) &&
    (Array.isArray(state.shipments) ? state.shipments : []).some((shipment) =>
      String(shipment?.orderId ?? "") === String(currentOrder.id ?? "") && shipmentBlocksInventory(shipment)
    )
  ) {
    throw new Error("订单已经出库，不能再修改运费方式");
  }
  const requestedTiming = body.shippingSettlementTiming ?? currentOrder?.shippingSettlementTiming;
  if (requestedTiming != null && !["before_shipping", "after_shipping"].includes(requestedTiming)) {
    throw new Error("请选择有效运费结算时间");
  }
  if (body.shippingSettlementVersion != null && body.shippingSettlementVersion !== 1) throw new Error("运费结算版本不正确");
  const settlementVersion = currentOrder
    ? currentOrder.shippingSettlementVersion === 1 || currentOrder.shippingSettlementTiming ? 1 : undefined
    : body.shippingSettlementVersion === 1 || requestedTiming ? 1 : undefined;
  if (currentOrder && !settlementVersion && (requestedTiming || body.shippingSettlementVersion)) {
    throw new Error("历史订单保留原运费规则，请勿直接切换结算流程");
  }
  const shippingSettlementTiming = shippingFeeMode === "prepaid" && !isPickupOrder
    ? requestedTiming ?? (settlementVersion === 1 ? "after_shipping" : undefined) : undefined;
  const requestedShippingFee = normalizeMoney(body.shippingFee ?? currentOrder?.shippingFee, "Shipping fee");
  const shippingFee = shippingFeeMode === "collect" || shippingSettlementTiming === "after_shipping" ? 0 : requestedShippingFee;
  if (shippingSettlementTiming === "before_shipping" && shippingFee <= 0) throw new Error("先结算运费时，请填写大于 0 的预计运费");
  if (currentOrder && settlementVersion === 1) {
    const locked = (currentOrder.payments ?? []).length > 0 || paymentClaims(currentOrder).some(claim => claim.status !== "rejected") ||
      (state.shipments ?? []).some(shipment => shipment.orderId === currentOrder.id && shipmentBlocksInventory(shipment));
    if (locked && (shippingSettlementTiming !== currentOrder.shippingSettlementTiming || shippingFeeMode !== normalizeShippingFeeMode(currentOrder.shippingFeeMode, currentOrder.source) ||
      Math.abs(shippingFee - Number(currentOrder.shippingFee || 0)) > 0.005)) {
      throw httpError(409, "订单已有收款、付款凭证或出库记录，不能再修改运费承担方式、结算时间或预计运费", "SHIPPING_SETTLEMENT_LOCKED");
    }
  }
  const packagingFee = currentOrder
    ? normalizeMoney(currentOrder.packagingFee ?? configuredOrderPackagingFee(state.systemSettings), "Packaging fee")
    : configuredOrderPackagingFee(state.systemSettings);
  const discount = normalizeMoney(body.discount ?? currentOrder?.discount, "Discount");
  if (currentOrder?.voucher && discount < currentOrder.voucher.amount) {
    throw httpError(409, "订单优惠不能低于已用抵扣券面额", "ORDER_VOUCHER_LOCKED");
  }
  const itemsTotal = items.reduce((sum, item) => sum + item.price, 0);
  const minimumReturnTotal = orderMinimumReturnFloorTotal(items);
  const goodsNetTotal = Number((itemsTotal - discount).toFixed(2));
  const customerShippingFee = shippingFeeMode === "prepaid" ? shippingFee : 0;
  if (itemsTotal + customerShippingFee + packagingFee - discount < -0.005) {
    throw new Error("折扣过大，应付金额不能为负数");
  }
  if (goodsNetTotal <= minimumReturnTotal + 0.005) {
    throw new Error(`商品折后金额必须高于最低回厂价合计 ¥${minimumReturnTotal.toFixed(2)}`);
  }
  return {
    siteId,
    customerId,
    date,
    source,
    platformOrderNo: platformOrderNo || undefined,
    douyinOrderNo: source === "平台下单" ? platformOrderNo : "",
    paymentMethodId: paymentMethodId || undefined,
    paymentMethodName,
    paymentChannel: paymentChannel || undefined,
    paymentAccount,
    paymentReference,
    shippingAddress,
    plannedShipDate: plannedShipDate || undefined,
    plannedCarrier,
    ...contact,
    items,
    shippingFeeMode,
    shippingSettlementTiming,
    shippingFee,
    packagingFee,
    discount,
    notes: String(body.notes ?? currentOrder?.notes ?? ""),
  };
}

function setStockSoldForOrders(state = {}, orders = [], previousState = state) {
  const activeOrderIds = new Set();
  const previousOrderIds = new Set();
  for (const order of Array.isArray(previousState.orders) ? previousState.orders : []) {
    if (!order || order.status === "cancelled") continue;
    for (const item of Array.isArray(order.items) ? order.items : []) {
      if (orderItemKeepsInventory(item) && String(item?.stockItemId ?? "")) previousOrderIds.add(String(item.stockItemId));
    }
  }
  for (const order of orders) {
    if (!order || order.status === "cancelled") continue;
    for (const item of Array.isArray(order.items) ? order.items : []) {
      if (!orderItemKeepsInventory(item)) continue;
      const stockId = String(item?.stockItemId ?? "");
      if (stockId) activeOrderIds.add(stockId);
    }
  }
  const stock = (Array.isArray(state.stock) ? state.stock : []).map((stockItem) =>
    activeOrderIds.has(String(stockItem?.id ?? ""))
      ? stockItem.sold === true ? stockItem : { ...stockItem, sold: true }
      : previousOrderIds.has(String(stockItem?.id ?? "")) && stockItem.sold !== false ? { ...stockItem, sold: false } : stockItem
  );
  return reconcileReleasedStockPricing(previousState, { ...state, orders, stock }).stock;
}

function orderReleaseHistoryPatch(req, before, after, source, changedAt) {
  const records = orderReleasedStockChanges({ before, after, account: req.auth?.account, source, changedAt });
  return records.length ? {
    stockStatusHistory: [...(Array.isArray(before.stockStatusHistory) ? before.stockStatusHistory : []), ...records],
  } : {};
}

function deletedIdsByKey(current = [], next = []) {
  const nextIds = new Set((Array.isArray(next) ? next : []).map((item) => String(item?.id ?? "")).filter(Boolean));
  return (Array.isArray(current) ? current : [])
    .map((item) => String(item?.id ?? ""))
    .filter((id) => id && !nextIds.has(id));
}

function mapRecordsById(items = []) {
  return new Map((Array.isArray(items) ? items : [])
    .map((item) => [String(item?.id ?? ""), item])
    .filter(([id]) => id));
}

function paymentChangeAction(currentPayments = [], nextPayments = []) {
  const currentById = mapRecordsById(currentPayments);
  const nextById = mapRecordsById(nextPayments);
  if ([...nextById.keys()].some((id) => !currentById.has(id))) return "create";
  if ([...currentById.keys()].some((id) => !nextById.has(id))) return "delete";
  if ([...nextById.entries()].some(([id, payment]) => stableJson(currentById.get(id)) !== stableJson(payment))) return "update";
  return null;
}

function validateOrderShippingFeesRecorded(order = {}, shipments = []) {
  const mode = normalizeShippingFeeMode(order?.shippingFeeMode, order?.source);
  const relatedShipments = (Array.isArray(shipments) ? shipments : []).filter((shipment) =>
    String(shipment?.orderId ?? "") === String(order?.id ?? "") && countsAsCompletionShipment(shipment)
  );
  if (shipmentsHavePendingActualShippingFee(mode, relatedShipments)) {
    throw new Error(`${mode === "free" ? "包邮" : "寄付"}订单尚有发货单未填写实际运费，不能完成订单`);
  }
}

function validateOrderCanComplete(order = {}, shipments = []) {
  const activeShipments = shipments.filter((shipment) =>
    String(shipment?.orderId ?? "") === String(order.id ?? "") && countsAsCompletionShipment(shipment)
  );
  for (const shipment of activeShipments) {
    if (shipment.fulfillmentCorrection) assertFulfillmentCorrectionAllowsProgress(shipment);
  }
  const shippedIds = new Set(activeShipments.flatMap((shipment) =>
    Array.isArray(shipment?.itemStockIds) ? shipment.itemStockIds.map((id) => String(id)) : []
  ));
  const orderItems = (Array.isArray(order.items) ? order.items : []).filter(orderItemKeepsInventory);
  if (orderItems.length === 0 || !orderItems.every((item) => shippedIds.has(String(item?.stockItemId ?? "")))) {
    throw new Error("订单尚有商品未发货，不能标记完成");
  }
  const allShipmentsResolved = activeShipments.length > 0 && activeShipments.every(shipmentIsResolvedForCompletion);
  if (!allShipmentsResolved) {
    throw new Error("订单仍有未签收或未处理的发货，不能标记完成");
  }
  validateOrderShippingFeesRecorded(order, shipments);
  const completionFinancial = orderCompletionFinancialCheck(order, calcAmountDueForOrder(order, shipments));
  if (!completionFinancial.canComplete) {
    const error = new Error(completionFinancial.reasons.map(reason => reason.message).join("；"));
    error.statusCode = 409;
    error.code = "ORDER_COMPLETION_FINANCE_REQUIRED";
    error.completionFinancial = completionFinancial;
    throw error;
  }
}

function applyAutomaticOrderTransitions(state = {}) {
  const today = todayInChina();
  const outboundThreshold = addDaysToDateString(today, -3);
  const shippedThreshold = addDaysToDateString(today, -5);
  const now = nowDatetimeInChina();
  const shipments = Array.isArray(state.shipments) ? state.shipments : [];
  const orders = Array.isArray(state.orders) ? state.orders : [];
  let autoShippedCount = 0;
  let autoDeliveredCount = 0;
  let paymentBlockedCount = 0;
  let notificationCount = 0;
  let nextNotifications = currentStationNotifications(state);

  const nextShipments = shipments.map((shipment) => {
    if (shipment.fulfillmentCorrection && fulfillmentCorrectionBlocksProgress(shipment)) return shipment;
    const status = String(shipment?.status ?? "");
    if (status === "outbound") {
      // New packing workflows require an explicit human confirmation after
      // photo/video evidence; elapsed time must never ship an unpacked order.
      if (shipment.packingWorkflowVersion === 1) return shipment;
      const outboundDate = datePart(shipment.fulfillmentCorrection?.actualShippedAt || shipment.outboundDate || shipment.createdAt || shipment.shipDate);
      if (isDateOnOrBefore(outboundDate, outboundThreshold)) {
        const order = orders.find((item) => String(item?.id ?? "") === String(shipment?.orderId ?? ""));
        const gate = order ? shipmentPaymentGateForOrder(order, shipments) : null;
        if (gate && !gate.canShip) {
          paymentBlockedCount += 1;
          try {
            const ensured = ensureOrderCreditSaleNotifications(
              { ...state, notifications: nextNotifications },
              order,
              gate,
              "system"
            );
            nextNotifications = ensured.notifications;
            if (ensured.changed) notificationCount += 1;
          } catch (error) {
            console.warn("[auto-orders] notify failed", diagnosticCode(error));
          }
          return shipment;
        }
        autoShippedCount += 1;
        return paymentEvidenceShipmentSnapshot({
          ...shipment, status: "shipped", shippedAt: shipment.shippedAt || now,
          shipDate: shipment.fulfillmentCorrection ? shipment.shipDate || today : today,
        }, order || {}, order ? calcAmountDueForOrder(order, shipments) : 0, "auto_confirm", now);
      }
    }
    if (status === "shipped") {
      const shippedDate = datePart(shipment.fulfillmentCorrection?.actualShippedAt || shipment.shippedAt || shipment.shipDate || shipment.outboundDate || shipment.createdAt);
      if (isDateOnOrBefore(shippedDate, shippedThreshold)) {
        autoDeliveredCount += 1;
        return {
          ...shipment,
          status: "delivered",
          deliveredAt: shipment.deliveredAt || now,
        };
      }
    }
    return shipment;
  });

  // Only an explicit completion by the owner or an administrator can close
  // the order and start loyalty processing. Keep the counter for existing logs.
  const autoCompletedCount = 0;
  const changed = autoShippedCount > 0 || autoDeliveredCount > 0 || notificationCount > 0;
  if (!changed) {
    return {
      changed: false,
      state,
      summary: { autoShippedCount, autoDeliveredCount, autoCompletedCount, paymentBlockedCount, notificationCount },
    };
  }

  const details = [
    autoShippedCount > 0 ? `出库满 3 天自动确认发货 ${autoShippedCount} 单` : "",
    autoDeliveredCount > 0 ? `发货满 5 天自动签收 ${autoDeliveredCount} 单` : "",
    notificationCount > 0 ? `未核销订单发送赊销确认站内信 ${notificationCount} 条` : "",
  ].filter(Boolean).join("；");
  const operationLog = {
    id: uid("log"),
    time: new Date().toISOString(),
    operator: "system",
    module: "订单管理",
    action: "自动流转",
    detail: details,
  };

  return {
    changed: true,
    state: closeEndedOrderOwnerAssignments(state, {
      ...state,
      shipments: nextShipments,
      notifications: nextNotifications,
      operationLogs: pushOperationLog(state.operationLogs, operationLog),
    }),
    operationLog,
    summary: { autoShippedCount, autoDeliveredCount, autoCompletedCount, paymentBlockedCount, notificationCount },
  };
}

const ORDER_STATUS_VALUES = new Set(["pending", "shipped", "completed", "cancelled", "damaged"]);
const ORDER_MUTABLE_FIELD_KEYS = new Set([
  "siteId",
  "customerId",
  "date",
  "source",
  "platformOrderNo",
  "douyinOrderNo",
  "paymentMethodId",
  "paymentMethodName",
  "paymentChannel",
  "paymentAccount",
  "paymentReference",
  "shippingAddress",
  "plannedShipDate",
  "plannedCarrier",
  "contactPersonnelId",
  "contactPerson",
  "items",
  "shippingFeeMode",
  "shippingSettlementTiming",
  "shippingFee",
  "packagingFee",
  "discount",
  "notes",
]);

function orderMutableFieldsComparable(order = {}, state = {}, currentOrder = null) {
  return {
    siteId: normalizeSiteId(order.siteId),
    customerId: String(order.customerId ?? "").trim(),
    date: String(order.date ?? "").trim(),
    source: String(order.source ?? "").trim(),
    platformOrderNo: platformOrderNoForOrder(order),
    douyinOrderNo: String(order.douyinOrderNo ?? "").trim(),
    paymentMethodId: String(order.paymentMethodId ?? "").trim() || undefined,
    paymentMethodName: String(order.paymentMethodName ?? "").trim(),
    paymentChannel: normalizePaymentChannel(order.paymentChannel) || undefined,
    paymentAccount: String(order.paymentAccount ?? "").trim(),
    paymentReference: String(order.paymentReference ?? "").trim(),
    shippingAddress: String(order.shippingAddress ?? "").trim(),
    plannedShipDate: String(order.plannedShipDate ?? "").trim() || undefined,
    plannedCarrier: String(order.plannedCarrier ?? "").trim() || undefined,
    contactPersonnelId: String(order.contactPersonnelId ?? "").trim() || undefined,
    contactPerson: String(order.contactPerson ?? "").trim(),
    items: (Array.isArray(order.items) ? order.items : []).map((item) => {
      const stockItemId = String(item?.stockItemId ?? "").trim();
      const productId = String(item?.productId ?? "").trim();
      const existingItem = (Array.isArray(currentOrder?.items) ? currentOrder.items : [])
        .find((orderItem) => String(orderItem?.stockItemId ?? "") === stockItemId);
      const product = findProductById(state, productId || existingItem?.productId);
      const inventoryRemovedAt = String(existingItem?.inventoryRemovedAt ?? item?.inventoryRemovedAt ?? "").trim();
      const inventoryRemovedBy = String(existingItem?.inventoryRemovedBy ?? item?.inventoryRemovedBy ?? "").trim();
      const stockItem = (Array.isArray(state.stock) ? state.stock : [])
        .find((stock) => String(stock?.id ?? "") === stockItemId);
      const fishCode = String(stockItem?.code ?? existingItem?.fishCode ?? item?.fishCode ?? "").trim();
      const minReturnPriceExempt = sickMinimumReturnExemption(stockItem, existingItem);
      return {
        stockItemId,
        ...(item?.saleSiteId ? { saleSiteId: item.saleSiteId } : {}),
        ...(item?.saleStockItemId ? { saleStockItemId: item.saleStockItemId } : {}),
        ...(item?.care ? { care: item.care } : {}),
        ...(fishCode ? { fishCode } : {}),
        productId,
        price: normalizeMoney(item?.price, "Order item price"),
        minReturnPrice: normalizeMinReturnPrice(item?.minReturnPrice ?? existingItem?.minReturnPrice ?? product?.minReturnPrice ?? 0),
        ...(minReturnPriceExempt ? {
          minReturnPriceExempt: true,
          minReturnPriceExemptReason: "sick",
        } : {}),
        commissionRate: 0,
        ...(inventoryRemovedAt ? { inventoryRemovedAt } : {}),
        ...(inventoryRemovedBy ? { inventoryRemovedBy } : {}),
      };
    }),
    shippingFeeMode: normalizeShippingFeeMode(order.shippingFeeMode, order.source),
    shippingSettlementTiming: order.shippingSettlementTiming,
    shippingFee: normalizeMoney(order.shippingFee, "Shipping fee"),
    packagingFee: normalizeMoney(order.packagingFee, "Packaging fee"),
    discount: normalizeMoney(order.discount, "Discount"),
    notes: String(order.notes ?? ""),
  };
}

function orderProtectedFieldsComparable(order = {}) {
  return Object.fromEntries(
    Object.entries(order && typeof order === "object" ? order : {})
      .filter(([key]) => !ORDER_MUTABLE_FIELD_KEYS.has(key) && key !== "payments" && key !== "status")
      .sort(([left], [right]) => left.localeCompare(right))
  );
}

function shipmentBlocksOrderItemRemoval(shipment = {}) {
  return shipmentBlocksInventory(shipment) && !(shipment?.status === "damaged" && shipment?.damageResolution === "reship");
}

function validateOrderBusinessFieldsForPatch(currentOrder = {}, nextOrder = {}, nextState = {}, req = {}) {
  const normalized = normalizeOrderMutationInput(nextState, nextOrder, currentOrder, {
    visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, nextState),
  });
  if (stableJson(normalized) !== stableJson(orderMutableFieldsComparable(nextOrder, nextState, currentOrder))) {
    throw new Error("订单字段必须符合订单专用接口的服务端校验结果");
  }
  if (stableJson(orderProtectedFieldsComparable(currentOrder)) !== stableJson(orderProtectedFieldsComparable(nextOrder))) {
    throw new Error("订单编号、创建时间等系统字段不能通过状态补丁修改");
  }

  const nextItemIds = new Set((Array.isArray(nextOrder.items) ? nextOrder.items : [])
    .map((item) => String(item?.stockItemId ?? ""))
    .filter(Boolean));
  const removedItemIds = (Array.isArray(currentOrder.items) ? currentOrder.items : [])
    .map((item) => String(item?.stockItemId ?? ""))
    .filter((id) => id && !nextItemIds.has(id));
  if (removedItemIds.length === 0) return;
  const blockedItemIds = new Set();
  for (const shipment of Array.isArray(nextState.shipments) ? nextState.shipments : []) {
    if (!shipmentBlocksOrderItemRemoval(shipment)) continue;
    for (const id of Array.isArray(shipment.itemStockIds) ? shipment.itemStockIds : []) {
      const stockId = String(id ?? "");
      if (stockId) blockedItemIds.add(stockId);
    }
  }
  if (removedItemIds.some((id) => blockedItemIds.has(id))) {
    throw new Error("已出库或发货的商品不能直接从订单中删除");
  }
}

function validateOrderStatusForPatch(req, currentOrder = {}, nextOrder = {}, nextShipments = []) {
  const currentStatus = String(currentOrder.status ?? "pending");
  const nextStatus = String(nextOrder.status ?? "pending");
  if (!ORDER_STATUS_VALUES.has(nextStatus)) throw new Error(`不支持的订单状态：${nextStatus || "unknown"}`);
  if (currentStatus === nextStatus) return;

  requireOrderPermissionForAuth(req, "update");
  if (nextStatus === "cancelled") {
    throw new Error("取消订单必须通过订单专用接口");
  }
  if (nextStatus === "completed") {
    throw httpError(409, "完成订单必须通过完成订单入口，核对财务与履约条件", "ORDER_COMPLETION_DEDICATED_REQUIRED");
  }

  const relatedShipments = nextShipments.filter((shipment) =>
    String(shipment?.orderId ?? "") === String(nextOrder.id ?? "") && shipmentBlocksInventory(shipment)
  );
  if (nextStatus === "pending") {
    if (relatedShipments.length > 0) throw new Error("订单仍有关联发货记录，不能直接改回待处理");
    return;
  }
  if (nextStatus === "shipped") {
    if (relatedShipments.length === 0) throw new Error("没有有效发货记录，不能直接改为已发货");
    return;
  }
  if (nextStatus === "damaged") {
    const hasDamagedShipment = relatedShipments.some((shipment) => shipment?.status === "damaged");
    if (!hasDamagedShipment) throw new Error("没有报损发货记录，不能直接改为报损");
  }
}

function validateShipmentPatchTransition(currentShipment = {}, nextShipment = {}) {
  const from = String(currentShipment.status ?? "");
  const to = String(nextShipment.status ?? "");
  if (currentShipment.fulfillmentCorrection && from !== to && ["shipped", "delivered"].includes(to)) assertFulfillmentCorrectionAllowsProgress(currentShipment, to);
  const shipMethod = String(nextShipment.shipMethod ?? currentShipment.shipMethod ?? "express");
  const proof = Array.isArray(nextShipment.packingProof) ? nextShipment.packingProof : [];
  const allowed = new Set([
    "outbound:outbound",
    "outbound:shipped",
    "outbound:delivered",
    "shipped:shipped",
    "shipped:delivered",
    "shipped:damaged",
    "delivered:delivered",
    "damaged:damaged",
  ]);
  if (!allowed.has(`${from}:${to}`)) {
    throw new Error(`不允许的发货状态流转：${from || "unknown"} -> ${to || "unknown"}`);
  }
  if (to === "damaged" && !["refund", "reship"].includes(String(nextShipment.damageResolution ?? ""))) {
    throw new Error("发货报损必须选择退款或补发处理方式");
  }
  if (from === "outbound" && to === "delivered") {
    if (shipMethod !== "pickup") throw new Error("快递发货必须先确认发货，不能直接签收");
    if (proof.length < 2) throw new Error("确认自取完成必须上传至少 2 张打包凭证");
  }
  if (from !== "delivered" && from !== "shipped" && to === "delivered" && proof.length < 2) {
    throw new Error("确认签收前必须已有至少 2 张打包凭证");
  }
  if (to === "shipped" && shipMethod !== "pickup") {
    if (proof.length < 2) throw new Error("确认发货必须上传至少 2 张打包凭证");
  }
}

function validateOrderStatePatch(req, current = {}, next = {}, changedKeys = []) {
  const changed = new Set(changedKeys);
  if (!changed.has("orders") && !changed.has("shipments") && !changed.has("stock")) return;

  const currentOrders = Array.isArray(current.orders) ? current.orders : [];
  const nextOrders = Array.isArray(next.orders) ? next.orders : [];
  const currentShipments = Array.isArray(current.shipments) ? current.shipments : [];
  const nextShipments = Array.isArray(next.shipments) ? next.shipments : [];
  const currentOrdersById = mapRecordsById(currentOrders);
  const nextOrdersById = mapRecordsById(nextOrders);
  const currentShipmentsById = mapRecordsById(currentShipments);
  const nextShipmentsById = mapRecordsById(nextShipments);

  for (const order of nextOrders) {
    if (changed.has("orders")) assertOrderItemHistoryUnchanged(currentOrdersById.get(String(order?.id ?? "")), order);
    for (const payment of Array.isArray(order?.payments) ? order.payments : []) {
      // The equality check below already forbids changing ANY payment via a state patch.
      if (!isStoredValuePayment(payment)) normalizePaymentRecord(payment);
    }
  }

  for (const [orderId, nextOrder] of nextOrdersById.entries()) {
    const currentOrder = currentOrdersById.get(orderId);
    if (!currentOrder) throw new Error("新建订单必须通过订单专用接口");
    if (stableJson(currentOrder) === stableJson(nextOrder)) continue;
    assertOrderBusinessMutationOwner(current, currentOrder, req.auth.account);
    assertOrderAcquisitionTagUnchanged(currentOrder, nextOrder);
    assertNewCustomerCustomerUnchanged(currentOrder, nextOrder);
    if (String(currentOrder.customerId ?? "") !== String(nextOrder.customerId ?? "")) {
      throw httpError(409, "更换客户请通过订单编辑或关联客户入口操作", "ORDER_CUSTOMER_LINK_REQUIRED");
    }
    assertOrderWholesaleTagUnchanged(currentOrder, nextOrder);
    assertOrderOwnerAssignmentUnchanged(currentOrder, nextOrder);
    assertPaymentClaimsUnchanged(currentOrder, nextOrder);
    assertPaymentCorrectionsUnchanged(currentOrder, nextOrder);
    if (stableJson(currentOrder.payments ?? []) !== stableJson(nextOrder.payments ?? [])) throw httpError(409, "资金记录请通过财务专用登记、撤销或更正入口操作", "PAYMENT_CORRECTION_DEDICATED_REQUIRED");
    if (stableJson(currentOrder.voucher) !== stableJson(nextOrder.voucher)) {
      throw httpError(409, "订单用券记录由服务器维护", "ORDER_VOUCHER_LOCKED");
    }
    assertOrderSalesMetadataUnchanged(currentOrder, nextOrder, { partial: false });
    if (currentOrder.loyaltyCompletedAt !== nextOrder.loyaltyCompletedAt) {
      throw httpError(409, "订单积分完成记录由服务器生成", "ORDER_POINTS_COMPLETION_IMMUTABLE");
    }
    if (["shippingFee", "shippingFeeMode", "packagingFee", "discount", "source"].some(key => stableJson(currentOrder[key]) !== stableJson(nextOrder[key]))) {
      throw httpError(409, "订单成交金额相关字段必须通过订单编辑入口修改", "ORDER_SALES_EDIT_DEDICATED_REQUIRED");
    }
    if (currentOrder.shippingSettlementTiming !== nextOrder.shippingSettlementTiming) throw httpError(409, "运费结算方式必须通过订单编辑入口修改", "SHIPPING_SETTLEMENT_DEDICATED_REQUIRED");
    const currentPaymentById = new Map((currentOrder.payments ?? []).map(payment => [String(payment.id), payment]));
    for (const payment of nextOrder.payments ?? []) assertShippingPaymentMetadataUnchanged(currentPaymentById.get(String(payment.id)) || {}, payment);
    for (const payment of currentOrder.payments ?? []) {
      if (SHIPPING_PAYMENT_METADATA.some(key => payment[key] != null) && !(nextOrder.payments ?? []).some(item => String(item.id) === String(payment.id))) {
        throw httpError(409, "运费资金记录不能通过通用保存删除", "SHIPPING_PAYMENT_METADATA_IMMUTABLE");
      }
    }
    if ((nextOrder.payments ?? []).some(payment => payment.type === "refund" && currentPaymentById.get(String(payment.id))?.type !== "refund")) {
      throw httpError(409, "新退款必须通过退款或资金记录专用入口登记，不能通过通用保存新增", "ORDER_REFUND_SNAPSHOT_REQUIRED");
    }
    if (paymentClaims(currentOrder).some(claim => claim.status === "approved") && stableJson(currentOrder.payments) !== stableJson(nextOrder.payments)) {
      throw httpError(409, "已关联付款凭证的资金记录必须通过财务专用入口操作，不能通过通用保存修改", "PAYMENT_PROOF_PAYMENT_LOCKED");
    }
    for (const claim of paymentClaims(currentOrder).filter(claim => claim.status === "approved")) {
      const beforePayment = (currentOrder.payments ?? []).find(payment => payment.id === claim.paymentId);
      const afterPayment = (nextOrder.payments ?? []).find(payment => payment.id === claim.paymentId);
      if (stableJson(beforePayment) !== stableJson(afterPayment)) throw httpError(409, "已核验付款凭证关联的收款不可通过通用保存修改", "PAYMENT_PROOF_PAYMENT_LOCKED");
    }

    if (currentOrder.status === "completed") throw new Error("已完成订单不能再修改");
    if (currentOrder.status === "cancelled") throw new Error("已取消订单不能再修改");
    if (stableJson(currentOrder.items ?? []) !== stableJson(nextOrder.items ?? [])) {
      throw httpError(409, "订单鱼明细必须通过订单编辑专用接口修改，请刷新后重试");
    }

    validateOrderBusinessFieldsForPatch(currentOrder, nextOrder, next, req);
    validateOrderStatusForPatch(req, currentOrder, nextOrder, nextShipments);

    const paymentAction = paymentChangeAction(currentOrder.payments ?? [], nextOrder.payments ?? []);
    if (paymentAction && (hasShippingSettlement(currentOrder) || usesOrderCashier(currentOrder))) throw httpError(409, "新运费流程的资金记录必须通过收款凭证、运费退款或财务专用入口登记", "SHIPPING_SETTLEMENT_PAYMENT_DEDICATED_REQUIRED");
    if (paymentAction) {
      requireModulePermissionForAuth(req, "finance", paymentAction);
    }
  }

  for (const orderId of currentOrdersById.keys()) {
    if (!nextOrdersById.has(orderId)) throw new Error("删除订单必须通过订单专用接口");
  }

  for (const [shipmentId, nextShipment] of nextShipmentsById.entries()) {
    const currentShipment = currentShipmentsById.get(shipmentId);
    if (!currentShipment) throw new Error("新建发货单必须通过出库专用接口");
    if (stableJson(currentShipment) === stableJson(nextShipment)) continue;
    const currentRelatedOrder = resolveAuthorizedLockedShipmentTarget(req, current, shipmentId).order;
    const logisticsFields = new Set(["status", "trackingNo", "carrier", "packingProof", "notes", "shippedAt", "deliveredAt"]);
    const businessFields = shipment => Object.fromEntries(Object.entries(shipment).filter(([key]) => !logisticsFields.has(key)));
    if (stableJson(businessFields(currentShipment)) !== stableJson(businessFields(nextShipment)) ||
        (currentShipment.status !== nextShipment.status && !["shipped", "delivered"].includes(nextShipment.status))) {
      assertOrderBusinessMutationOwner(current, currentRelatedOrder, req.auth.account);
    }
    for (const key of ["pickingSlip", "packingWorkflowVersion", "packingProof", "packingVideos", "packingProofUpdatedAt", "packingProofUpdatedBy", "packingProofUpdatedByName"]) {
      if (stableJson(currentShipment[key]) !== stableJson(nextShipment[key])) {
        throw httpError(409, "出库单和打包凭证只能通过发货专用入口更新", "SHIPMENT_PACKING_DEDICATED_REQUIRED");
      }
    }
    if (currentShipment.status === "outbound" && ["shipped", "delivered"].includes(nextShipment.status)) {
      throw httpError(409, "请上传打包凭证后通过确认发货入口操作", "SHIPMENT_CONFIRM_DEDICATED_REQUIRED");
    }
    assertFulfillmentCorrectionUnchanged(currentShipment, nextShipment);
    for (const key of ["damageEvents", "damageReplacements", "damageAmount", "damageRefundAmount", "damagedAt"]) {
      if (stableJson(currentShipment[key]) !== stableJson(nextShipment[key])) {
        throw httpError(409, "发货报损和补发业务快照只能通过专用入口登记", "SHIPMENT_DAMAGE_SNAPSHOT_IMMUTABLE");
      }
    }
    if (stableJson(currentShipment.paymentEvidenceSnapshot) !== stableJson(nextShipment.paymentEvidenceSnapshot) ||
        stableJson(currentShipment.paymentEvidenceSnapshots) !== stableJson(nextShipment.paymentEvidenceSnapshots)) {
      throw httpError(409, "发货时的付款凭证和赊销快照为系统留存记录，不能修改", "PAYMENT_EVIDENCE_SNAPSHOT_IMMUTABLE");
    }
    const relatedOrder = nextOrdersById.get(String(nextShipment.orderId ?? ""));
    assertShipmentInventoryIdentityUnchanged(currentShipment, nextShipment, {
      expectedSiteId: relatedOrder?.siteId,
    });
    const validateAssignment = shipmentPatchRequiresAssignmentValidation(
      currentShipment,
      nextShipment,
      {
        orders: currentOrders,
        stock: current.stock,
      },
    );
    if (validateAssignment) {
      assertActiveShipmentInventoryAssignment(nextShipment, {
        orders: nextOrders,
        stock: next.stock,
      });
    }
    if (actualShippingFeeValuesDiffer(currentShipment.actualShippingFee, nextShipment.actualShippingFee) ||
        String(currentShipment.actualShippingFeeRecordedAt ?? "") !== String(nextShipment.actualShippingFeeRecordedAt ?? "")) {
      throw new Error("实际运费必须通过补录运费专用接口修改");
    }
    requireOrderPermissionForAuth(req, "update");
    if (relatedOrder?.status === "completed" || relatedOrder?.status === "cancelled") {
      throw new Error("已完成或已取消订单不能修改发货状态");
    }
    if (String(nextShipment.shipMethod ?? "express") === "express") {
      const nextCarrier = String(nextShipment.carrier ?? "").trim();
      const resolvedCarrier = resolveShippingCarrier(
        next.systemSettings,
        nextCarrier,
        currentShipment.carrier
      );
      if (resolvedCarrier !== nextCarrier) throw new Error("快递公司必须从后台启用项中选择");
    }
    validateShipmentPatchTransition(currentShipment, nextShipment);
    if (
      String(currentShipment.status ?? "") === "outbound" &&
      ["shipped", "delivered"].includes(String(nextShipment.status ?? "")) &&
      relatedOrder
    ) {
      const gate = shipmentPaymentGateForOrder(relatedOrder, nextShipments);
      if (!gate.canShip) throw new Error(`订单尚有 ¥${gate.outstandingAmount.toFixed(2)} 未核销，不能确认发货`);
    }
  }

  for (const [shipmentId, currentShipment] of currentShipmentsById.entries()) {
    if (nextShipmentsById.has(shipmentId)) continue;
    if (currentShipment.transferDispatch) throw httpError(409, "在途直接出库必须通过取消出库专用入口撤销，以恢复移缸在途状态");
    throw httpError(409, "取消出库必须通过专用入口逐条核对回缸和盘库补录，不能直接删除发货单", "SHIPMENT_CANCEL_REVIEW_REQUIRED");
  }

  if (changed.has("stock")) {
    const activeOrderStockIds = new Set();
    for (const order of nextOrders) {
      if (!order || order.status === "cancelled") continue;
      for (const item of Array.isArray(order.items) ? order.items : []) {
        if (!orderItemKeepsInventory(item)) continue;
        const stockId = String(item?.stockItemId ?? "");
        if (stockId) activeOrderStockIds.add(stockId);
      }
    }
    for (const stockItem of Array.isArray(next.stock) ? next.stock : []) {
      if (activeOrderStockIds.has(String(stockItem?.id ?? "")) && stockItem?.sold !== true) {
        throw new Error("订单关联库存不能被直接改回未售出");
      }
    }
  }
}

function validateReferenceIntegrity(current = {}, next = {}, changedKeys = []) {
  const changed = new Set(changedKeys);
  if (changed.has("species")) {
    const deletedSpeciesIds = new Set(deletedIdsByKey(current.species, next.species));
    if (deletedSpeciesIds.size > 0) {
      const used = (Array.isArray(current.products) ? current.products : [])
        .find((product) => deletedSpeciesIds.has(String(product?.speciesId ?? "")));
      if (used) throw new Error("该物种已被商品引用，不能删除");
    }
  }

  if (changed.has("products")) {
    const deletedProductIds = new Set(deletedIdsByKey(current.products, next.products));
    if (deletedProductIds.size > 0) {
      const usedByStock = (Array.isArray(current.stock) ? current.stock : [])
        .find((stock) => deletedProductIds.has(String(stock?.productId ?? "")));
      const usedByOrder = (Array.isArray(current.orders) ? current.orders : [])
        .find((order) => Array.isArray(order?.items) && order.items.some((item) => deletedProductIds.has(String(item?.productId ?? ""))));
      if (usedByStock || usedByOrder) throw new Error("该商品已被库存或订单引用，不能删除");
    }
  }

  if (changed.has("batches")) {
    const deletedBatchIds = new Set(deletedIdsByKey(current.batches, next.batches));
    if (deletedBatchIds.size > 0) {
      const used = (Array.isArray(current.stock) ? current.stock : [])
        .find((stock) => deletedBatchIds.has(String(stock?.batchId ?? "")));
      if (used) throw new Error("该采购批次已被库存引用，不能删除");
    }
  }

  if (changed.has("customers")) {
    const deletedCustomerIds = new Set(deletedIdsByKey(current.customers, next.customers));
    if (deletedCustomerIds.size > 0) {
      const used = (Array.isArray(current.orders) ? current.orders : [])
        .find((order) => deletedCustomerIds.has(String(order?.customerId ?? "")));
      if (used) throw new Error("该客户已被订单引用，不能删除");
    }
  }
}

function cosReady() {
  return Boolean(cosConfig.secretId && cosConfig.secretKey && cosConfig.bucket && cosConfig.region);
}

function getCosClient(purpose = "download") {
  if (!cosReady()) return null;
  if (purpose === "upload") {
    cosUploadClient ??= new COS({
      SecretId: cosConfig.secretId,
      SecretKey: cosConfig.secretKey,
      Timeout: COS_UPLOAD_TIMEOUT_MS,
    });
    return cosUploadClient;
  }
  cosDownloadClient ??= new COS({
    SecretId: cosConfig.secretId,
    SecretKey: cosConfig.secretKey,
    Timeout: COS_REQUEST_TIMEOUT_MS,
  });
  return cosDownloadClient;
}

function defaultCosBaseUrl() {
  return `https://${cosConfig.bucket}.cos.${cosConfig.region}.myqcloud.com`;
}

function cosBaseUrl() {
  return cosConfig.publicBaseUrl || defaultCosBaseUrl();
}

function objectUrlForKey(key) {
  return `${cosBaseUrl()}/${String(key).split("/").map(encodeURIComponent).join("/")}`;
}

function cosKeyFromUrl(value) {
  if (!cosReady() || typeof value !== "string" || !value.trim()) return "";
  try {
    const parsed = new URL(value);
    const allowedHosts = new Set([
      new URL(cosBaseUrl()).host,
      new URL(defaultCosBaseUrl()).host,
    ]);
    if (!allowedHosts.has(parsed.host)) return "";
    const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    if (!key || key.includes("..")) return "";
    if (cosConfig.prefix && !key.startsWith(`${cosConfig.prefix}/`)) return "";
    return key;
  } catch {
    return "";
  }
}

async function sendCosObject(req, res, key, cacheControl = "private, max-age=3600", options = {}) {
  const client = getCosClient("download");
  if (!client) {
    sendJson(req, res, 503, { error: "COS is not configured" });
    return;
  }
  const requestedRange = normalizeSingleByteRange(options.wechatVideo ? "" : req.headers.range);
  if (!requestedRange.valid) {
    res.writeHead(416, {
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }
  let releaseTranscodeSlot = null;
  let mediaOperationExpired = false;
  const acquisitionAbort = new AbortController();
  const abortAcquisition = () => acquisitionAbort.abort();
  let abortListenersAttached = true;
  const removeAbortListeners = () => {
    if (!abortListenersAttached) return;
    abortListenersAttached = false;
    req.removeListener("aborted", abortAcquisition);
    res.removeListener("close", abortAcquisition);
  };
  const releaseSlots = () => {
    removeAbortListeners();
    releaseTranscodeSlot?.();
  };
  const expireMediaOperation = (reason) => {
    const firstExpiration = !mediaOperationExpired;
    mediaOperationExpired = true;
    if (!acquisitionAbort.signal.aborted) acquisitionAbort.abort();
    releaseSlots();
    if (
      firstExpiration && reason === "timeout" &&
      !req.aborted && !res.destroyed && !res.headersSent
    ) {
      sendJson(req, res, 504, { error: "COS media request timed out" });
    }
  };
  req.once("aborted", abortAcquisition);
  res.once("close", abortAcquisition);
  try {
    if (options.wechatVideo) {
      releaseTranscodeSlot = await videoTranscodeLimiter.acquire({
        signal: acquisitionAbort.signal,
        onLeaseExpired: expireMediaOperation,
      });
    }
  } catch (error) {
    releaseSlots();
    if (error?.name === "AbortError" || req.aborted || res.destroyed) return;
    sendJson(req, res, error?.statusCode || 503, {
      error: clientErrorText(error) || "视频处理中，请稍后重试",
    });
    return;
  }
  if (req.aborted || res.destroyed) {
    mediaOperationExpired = true;
    releaseSlots();
    return;
  }
  const isHeadRequest = req.method === "HEAD";
  const requestParams = {
    Bucket: cosConfig.bucket,
    Region: cosConfig.region,
    Key: key,
    ...(!isHeadRequest && requestedRange.present ? { Range: requestedRange.value } : {}),
  };
  const objectMethod = isHeadRequest ? "headObject" : "getObject";
  client[objectMethod](requestParams, (error, data = {}) => {
    if (mediaOperationExpired || req.aborted || res.destroyed) {
      releaseSlots();
      return;
    }
    if (error) {
      releaseSlots();
      const status = Number(error.statusCode || error.status) || 502;
      if (status === 416) {
        const contentRange = upstreamHeader(error.headers, "content-range");
        res.writeHead(416, {
          "Accept-Ranges": "bytes",
          "Cache-Control": cacheControl,
          ...(contentRange ? { "Content-Range": contentRange } : {}),
        });
        res.end();
        return;
      }
      sendJson(req, res, status === 404 ? 404 : 502, { error: "Failed to load COS object" });
      return;
    }
    const body = isHeadRequest ? Buffer.alloc(0) : (data.Body ?? Buffer.alloc(0));
    let contentType = data.ContentType || upstreamHeader(data.headers, "content-type") || mimeForExtension(extname(key));
    const safeHeaders = {};
    if (options.wechatVideo && String(contentType).startsWith("video/")) {
      transcodeVideoToWechatMp4(body, contentType, { slotAcquired: true })
        .then((mp4Buffer) => {
          if (mediaOperationExpired || req.aborted || res.destroyed) return;
          res._logicalResponseBytes = mp4Buffer.length;
          res.writeHead(200, {
            "Content-Type": "video/mp4",
            "Content-Disposition": "inline; filename=\"wechat-video.mp4\"",
            "Cache-Control": cacheControl,
            ...safeHeaders,
          });
          res.end(mp4Buffer);
        })
        .catch((transcodeError) => {
          if (mediaOperationExpired || req.aborted || res.destroyed) return;
          console.warn("Failed to transcode COS video", diagnosticCode(transcodeError));
          sendJson(req, res, 502, { error: "视频转码失败，请稍后重试" });
        })
        .finally(() => {
          releaseSlots();
        });
      return;
    }
    const delivery = cosObjectDelivery({
      bodyLength: Buffer.byteLength(body),
      cacheControl,
      contentLength: isHeadRequest
        ? (data.ContentLength || upstreamHeader(data.headers, "content-length"))
        : Buffer.byteLength(body),
      contentType,
      extraHeaders: safeHeaders,
      range: requestedRange.value,
      upstreamHeaders: data.headers,
      upstreamStatusCode: data.statusCode,
    });
    res._logicalResponseBytes = Buffer.byteLength(body);
    res.writeHead(delivery.statusCode, delivery.headers);
    if (isHeadRequest) {
      res.end(releaseSlots);
      return;
    }
    res.end(body, releaseSlots);
  });
}

async function signedCosObjectUrl(key, options = {}) {
  const client = getCosClient();
  if (!client) return "";
  const normalizedOptions = typeof options === "string"
    ? { queryString: options }
    : (options && typeof options === "object" ? options : {});
  return await new Promise((resolvePromise, rejectPromise) => {
    const params = {
      Bucket: cosConfig.bucket,
      Region: cosConfig.region,
      Key: key,
      Sign: true,
      ...(normalizedOptions.method ? { Method: normalizedOptions.method } : {}),
      Expires: Math.min(3600, Math.max(60, Number(normalizedOptions.expires) || 3600)),
    };
    if (normalizedOptions.queryString) params.QueryString = normalizedOptions.queryString;
    if (normalizedOptions.query && typeof normalizedOptions.query === "object") {
      params.Query = normalizedOptions.query;
    }
    client.getObjectUrl(params, (error, data = {}) => {
      if (error) {
        rejectPromise(error);
        return;
      }
      resolvePromise(typeof data === "string" ? data : (data.Url || data.url || ""));
    });
  });
}

function mediaAttachmentDisposition(filename, fallbackExtension = ".bin") {
  const safeName = sanitizeAttachmentFilename(filename || `fishroom-media${fallbackExtension}`);
  const safeExtension = /^\.[a-z0-9]{1,8}$/i.test(extname(safeName))
    ? extname(safeName).toLowerCase()
    : fallbackExtension;
  return `attachment; filename="fishroom-media${safeExtension}"; filename*=UTF-8''${encodeURIComponent(safeName)}`;
}

function httpError(statusCode, message, code = "") {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (code) error.code = code;
  return error;
}

async function requireBioRecordMediaDownloadAccess(req, {
  stockItemId,
  recordId,
  mediaUrl,
  mediaType,
}) {
  const { rows } = await pool.query(
    `WITH source AS MATERIALIZED (
       SELECT data
       FROM app_state
       WHERE id = $1
     ),
     target_stock AS MATERIALIZED (
       SELECT stock_item
       FROM source,
         LATERAL jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS stock_rows(stock_item)
       WHERE btrim(COALESCE(stock_item ->> 'id', '')) = $2
     ),
     target_record AS MATERIALIZED (
       SELECT record_item
       ${detachedHistory ? `FROM (SELECT record AS record_item FROM app_bio_records WHERE state_id=$1) AS record_rows` : `FROM source,
         LATERAL jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb)) AS record_rows(record_item)`}
       WHERE btrim(COALESCE(record_item ->> 'id', '')) = $3
         AND btrim(COALESCE(record_item ->> 'stockItemId', '')) = $2
     )
     SELECT
       data -> 'sites' AS sites,
       data -> 'tankGroups' AS tank_groups,
       (SELECT count(*)::int FROM target_stock) AS stock_item_count,
       (SELECT stock_item FROM target_stock LIMIT 1) AS stock_item,
       (SELECT count(*)::int FROM target_record) AS record_count,
       (SELECT record_item FROM target_record LIMIT 1) AS record_item
     FROM source`,
    [stateId, stockItemId, recordId]
  );
  const row = rows[0] ?? {};
  const stockItemCount = Number(row.stock_item_count ?? 0);
  const recordCount = Number(row.record_count ?? 0);
  if (stockItemCount > 1 || recordCount > 1) {
    throw httpError(409, "媒体关联记录不唯一，无法安全下载", "BIO_MEDIA_REFERENCE_CONFLICT");
  }
  const stockItem = row.stock_item && typeof row.stock_item === "object" ? row.stock_item : null;
  const record = row.record_item && typeof row.record_item === "object" ? row.record_item : null;
  if (!stockItem || !record) throw httpError(404, "媒体不存在或无权下载");

  const state = {
    sites: Array.isArray(row.sites) ? row.sites : [],
    tankGroups: Array.isArray(row.tank_groups) ? row.tank_groups : [],
    stock: [stockItem],
  };
  const stockSubTankId = String(stockItem.subTankId ?? "").trim();
  const matchingTankGroups = stockSubTankId
    ? state.tankGroups.filter((group) =>
        (Array.isArray(group?.subTanks) ? group.subTanks : [])
          .some((tank) => String(tank?.id ?? "").trim() === stockSubTankId)
      )
    : [];
  if (matchingTankGroups.length > 1) {
    throw httpError(409, "库存鱼缸位关联不唯一，无法安全下载", "BIO_MEDIA_SITE_CONFLICT");
  }
  const directSiteId = String(stockItem.siteId ?? "").trim();
  const tankSiteId = String(matchingTankGroups[0]?.siteId ?? "").trim();
  if (tankSiteId && directSiteId && tankSiteId !== directSiteId) {
    throw httpError(409, "库存鱼场地关联不一致，无法安全下载", "BIO_MEDIA_SITE_CONFLICT");
  }
  const stockSiteId = tankSiteId || directSiteId;
  const matchingSites = state.sites.filter((site) => String(site?.id ?? "").trim() === stockSiteId);
  if (!stockSiteId || matchingSites.length !== 1) {
    throw httpError(404, "媒体不存在或无权下载");
  }
  const visibleSiteIds = visibleSiteIdsForAccount(req.auth?.account, state);
  if (!canAccessBioStockSite({ account: req.auth?.account, visibleSiteIds, stockSiteId })) {
    throw httpError(404, "媒体不存在或无权下载");
  }

  const field = mediaType === "image" ? "photos" : "videos";
  const referenced = Array.isArray(record[field]) && record[field].some((value) => String(value ?? "") === mediaUrl);
  if (!referenced) throw httpError(404, "媒体不存在或无权下载");
}

function imagePreviewQuery(widthValue) {
  const width = Math.min(1200, Math.max(80, Number(widthValue) || 360));
  return `imageMogr2/thumbnail/${Math.round(width)}x/quality/70/ignore-error/1`;
}

const SUPPORTED_VIDEO_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
  "video/3gpp",
  "video/3gpp2",
]);

function normalizeMediaMime(value) {
  return String(value ?? "").split(";", 1)[0].trim().toLowerCase();
}

function safePublicMediaContentType(contentType, key = "") {
  const supplied = normalizeMediaMime(contentType);
  if (isSafePublicMediaMime(supplied)) return supplied;
  const inferred = normalizeMediaMime(mimeForExtension(extname(key)));
  return isSafePublicMediaMime(inferred) ? inferred : "";
}

function prefixedCosKey(...parts) {
  return [cosConfig.prefix, ...parts]
    .filter(Boolean)
    .join("/")
    .replace(/\/+/g, "/")
    .replace(/^\/+/, "");
}

function extensionForMime(mime) {
  const normalized = String(mime || "").toLowerCase();
  if (normalized === "image/jpeg" || normalized === "image/jpg") return ".jpg";
  if (normalized === "image/png") return ".png";
  if (normalized === "image/webp") return ".webp";
  if (normalized === "image/gif") return ".gif";
  if (normalized === "image/heic") return ".heic";
  if (normalized === "image/heif") return ".heif";
  if (normalized === "video/mp4") return ".mp4";
  if (normalized === "video/webm") return ".webm";
  if (normalized === "video/quicktime") return ".mov";
  if (normalized === "video/x-m4v") return ".m4v";
  if (normalized === "video/3gpp") return ".3gp";
  if (normalized === "video/3gpp2") return ".3g2";
  return ".bin";
}

function mimeForExtension(ext) {
  const normalized = String(ext || "").toLowerCase();
  if (normalized === ".jpg" || normalized === ".jpeg") return "image/jpeg";
  if (normalized === ".png") return "image/png";
  if (normalized === ".webp") return "image/webp";
  if (normalized === ".gif") return "image/gif";
  if (normalized === ".heic") return "image/heic";
  if (normalized === ".heif") return "image/heif";
  if (normalized === ".mp4") return "video/mp4";
  if (normalized === ".webm") return "video/webm";
  if (normalized === ".mov") return "video/quicktime";
  if (normalized === ".m4v") return "video/x-m4v";
  if (normalized === ".3gp") return "video/3gpp";
  if (normalized === ".3g2") return "video/3gpp2";
  return "application/octet-stream";
}

async function probeVideoFile(inputPath) {
  const { stdout } = await execFileAsync(FFPROBE_PATH, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_streams",
    inputPath,
  ], {
    timeout: Math.min(VIDEO_TRANSCODE_TIMEOUT_MS, 30_000),
    maxBuffer: 2 * 1024 * 1024,
  });
  return JSON.parse(stdout || "{}");
}

async function prepareWechatVideoFile(inputPath, outputPath) {
  let fastRemux = false;
  let probeSucceeded = false;
  let selectedAudio = null;
  try {
    const probe = await probeVideoFile(inputPath);
    probeSucceeded = true;
    selectedAudio = selectWechatAudioStream(probe);
    fastRemux = canFastRemuxWechatVideo(probe, VIDEO_TRANSCODE_MAX_EDGE);
  } catch (error) {
    console.warn("Video probe failed; falling back to transcoding", diagnosticCode(error));
  }

  const audioMapArgs = ({ withoutAudio = false } = {}) => {
    if (withoutAudio || (probeSucceeded && !selectedAudio)) return ["-an"];
    if (selectedAudio) return ["-map", `0:${selectedAudio.index}`];
    // ffprobe failure should not reject an otherwise valid upload. Try the
    // first audio stream, then fall back to a video-only transcode below.
    return ["-map", "0:a:0?"];
  };

  if (fastRemux) {
    try {
      await execFileAsync(FFMPEG_PATH, [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-map",
        "0:v:0",
        ...audioMapArgs(),
        "-c:v",
        "copy",
        ...(selectedAudio ? ["-c:a", "copy"] : []),
        "-movflags",
        "+faststart",
        outputPath,
      ], {
        timeout: VIDEO_TRANSCODE_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });
      return { outputPath, mode: "remux" };
    } catch (error) {
      console.warn("Fast video remux failed; falling back to transcoding", diagnosticCode(error));
      await rm(outputPath, { force: true }).catch(() => undefined);
    }
  }

  const transcodeArgs = ({ withoutAudio = false } = {}) => [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-filter_threads",
      String(VIDEO_TRANSCODE_THREADS),
      "-filter_complex_threads",
      String(VIDEO_TRANSCODE_THREADS),
      "-i",
      inputPath,
      "-map",
      "0:v:0",
      ...audioMapArgs({ withoutAudio }),
      "-c:v",
      "libx264",
      "-threads:v",
      String(VIDEO_TRANSCODE_THREADS),
      "-preset",
      VIDEO_TRANSCODE_PRESET,
      "-crf",
      "23",
      "-vf",
      `scale='min(${VIDEO_TRANSCODE_MAX_EDGE},iw)':'min(${VIDEO_TRANSCODE_MAX_EDGE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
      "-pix_fmt",
      "yuv420p",
      "-profile:v",
      "main",
      "-level",
      "4.0",
      ...(!withoutAudio && (selectedAudio || !probeSucceeded)
        ? ["-c:a", "aac", "-b:a", "128k"]
        : []),
      "-movflags",
      "+faststart",
      outputPath,
  ];
  const execOptions = {
    timeout: VIDEO_TRANSCODE_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  };
  try {
    await execFileAsync(FFMPEG_PATH, transcodeArgs(), execOptions);
    return { outputPath, mode: "transcode" };
  } catch (error) {
    const attemptedAudio = Boolean(selectedAudio) || !probeSucceeded;
    if (!attemptedAudio) throw error;
    console.warn("Video audio transcode failed; retrying without audio", diagnosticCode(error));
    await rm(outputPath, { force: true }).catch(() => undefined);
    await execFileAsync(FFMPEG_PATH, transcodeArgs({ withoutAudio: true }), execOptions);
    return { outputPath, mode: "transcode-no-audio" };
  }
}

async function transcodeVideoToWechatMp4(buffer, sourceMime = "video/mp4", options = {}) {
  const releaseTranscodeSlot = options.slotAcquired ? null : await videoTranscodeLimiter.acquire();
  let tempDir = "";
  try {
    tempDir = await mkdtemp(join(tmpdir(), "fishroom-video-"));
    const inputPath = join(tempDir, `input${extensionForMime(sourceMime)}`);
    const outputPath = join(tempDir, "wechat.mp4");
    await writeFile(inputPath, buffer);
    await prepareWechatVideoFile(inputPath, outputPath);
    return await readFile(outputPath);
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    releaseTranscodeSlot?.();
  }
}

async function uploadBufferToCos(buffer, mime, key) {
  const client = getCosClient("upload");
  if (!client) return null;
  await new Promise((resolvePromise, rejectPromise) => {
    client.putObject({
      Bucket: cosConfig.bucket,
      Region: cosConfig.region,
      Key: key,
      Body: buffer,
      ContentType: mime || "application/octet-stream",
    }, (error) => {
      if (error) rejectPromise(error);
      else resolvePromise();
    });
  });
  return objectUrlForKey(key);
}

async function uploadFileToCos(filePath, mime, key) {
  const client = getCosClient("upload");
  if (!client) return null;
  const info = await stat(filePath);
  await new Promise((resolvePromise, rejectPromise) => {
    client.putObject({
      Bucket: cosConfig.bucket,
      Region: cosConfig.region,
      Key: key,
      Body: createReadStream(filePath),
      ContentLength: info.size,
      ContentType: mime || "application/octet-stream",
    }, (error) => {
      if (error) rejectPromise(error);
      else resolvePromise();
    });
  });
  return objectUrlForKey(key);
}

async function shortFileHash(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex").slice(0, 24);
}

async function storeOriginalMediaFile(filePath, mime) {
  const hash = await shortFileHash(filePath);
  const ext = extensionForMime(mime);
  const typeFolder = mime.startsWith("video/") ? "videos" : "images";
  const fileName = `${hash}${ext}`;
  if (cosReady()) {
    const cosUrl = await uploadFileToCos(
      filePath,
      mime,
      prefixedCosKey("original", typeFolder, fileName)
    );
    if (cosUrl) return cosUrl;
  }

  const folder = join(uploadDir, "original", typeFolder);
  const targetPath = join(folder, fileName);
  await mkdir(folder, { recursive: true });
  if (!existsSync(targetPath)) await copyFile(filePath, targetPath);
  return `/uploads/original/${typeFolder}/${fileName}`;
}

function localUploadPathFromUrl(value) {
  if (typeof value !== "string" || !value.startsWith("/uploads/")) return "";
  const relative = decodeURIComponent(value.replace(/^\/uploads\/?/, ""));
  const candidate = normalize(join(uploadDir, relative));
  // Private files must never be copied into COS or decoded by a public media route.
  if (isTransferPhotoPath(uploadDir, candidate) || isNewCustomerEvidencePath(uploadDir, candidate) || isPersonnelPrivateAttachmentPath(uploadDir, candidate)) return "";
  return candidate === uploadDir || candidate.startsWith(`${uploadDir}/`) ? candidate : "";
}

function isVideoDerivativePath(baseDirectory, candidatePath) {
  const derivativeRoot = normalize(join(baseDirectory, VIDEO_DERIVATIVE_DIRECTORY));
  const candidate = normalize(String(candidatePath ?? ""));
  return candidate === derivativeRoot || candidate.startsWith(`${derivativeRoot}${sep}`);
}

function videoDerivativePaths(descriptor) {
  const cacheId = videoDerivativeCacheId(descriptor.identity);
  return {
    cacheId,
    posterPath: join(uploadDir, videoDerivativeRelativePath(cacheId, VIDEO_DERIVATIVE_KINDS.poster)),
    previewPath: join(uploadDir, videoDerivativeRelativePath(cacheId, VIDEO_DERIVATIVE_KINDS.preview)),
    playbackPath: join(uploadDir, videoDerivativeRelativePath(cacheId, VIDEO_DERIVATIVE_KINDS.playback)),
  };
}

async function videoDerivativeFileReady(filePath, kind) {
  let handle = null;
  try {
    const info = await stat(filePath);
    const maximum = kind === VIDEO_DERIVATIVE_KINDS.poster
      ? MAX_VIDEO_POSTER_BYTES
      : kind === VIDEO_DERIVATIVE_KINDS.playback
        ? MAX_VIDEO_UPLOAD_BYTES
      : MAX_VIDEO_PREVIEW_BYTES;
    if (!info.isFile() || info.size < 12 || info.size > maximum) return false;
    handle = await open(filePath, "r");
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead < 8) return false;
    if (kind === VIDEO_DERIVATIVE_KINDS.poster) {
      return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    }
    return header.subarray(4, 8).toString("ascii") === "ftyp";
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function videoDerivativesReady(paths) {
  const [posterReady, previewReady] = await Promise.all([
    videoDerivativeFileReady(paths.posterPath, VIDEO_DERIVATIVE_KINDS.poster),
    videoDerivativeFileReady(paths.previewPath, VIDEO_DERIVATIVE_KINDS.preview),
  ]);
  return posterReady && previewReady;
}

async function assertVideoDerivativeSourceFile(filePath) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    const error = new Error("视频源文件不存在");
    error.statusCode = 404;
    throw error;
  }
  if (!info.isFile() || info.size <= 0) {
    const error = new Error("视频源文件不存在");
    error.statusCode = 404;
    throw error;
  }
  if (info.size > MAX_VIDEO_UPLOAD_BYTES) {
    const error = new Error("视频源文件超过处理上限");
    error.statusCode = 413;
    throw error;
  }
  return info;
}

async function cosObjectMetadata(key) {
  const client = getCosClient("download");
  if (!client) {
    const error = new Error("COS is not configured");
    error.statusCode = 503;
    throw error;
  }
  return await new Promise((resolvePromise, rejectPromise) => {
    client.headObject({
      Bucket: cosConfig.bucket,
      Region: cosConfig.region,
      Key: key,
    }, (error, data = {}) => {
      if (error) {
        const next = new Error(Number(error.statusCode || error.status) === 404
          ? "视频源文件不存在"
          : "视频源文件读取失败");
        next.statusCode = Number(error.statusCode || error.status) === 404 ? 404 : 502;
        rejectPromise(next);
        return;
      }
      const contentLength = Number(
        data.ContentLength || upstreamHeader(data.headers, "content-length")
      );
      const contentType = normalizeMediaMime(
        data.ContentType || upstreamHeader(data.headers, "content-type")
      );
      if (!Number.isSafeInteger(contentLength) || contentLength <= 0) {
        const next = new Error("视频源文件大小无效");
        next.statusCode = 502;
        rejectPromise(next);
        return;
      }
      if (contentLength > MAX_VIDEO_UPLOAD_BYTES) {
        const next = new Error("视频源文件超过处理上限");
        next.statusCode = 413;
        rejectPromise(next);
        return;
      }
      if (contentType && !SUPPORTED_VIDEO_MIMES.has(contentType)) {
        const next = new Error("视频源文件类型无效");
        next.statusCode = 415;
        rejectPromise(next);
        return;
      }
      resolvePromise({ contentLength, contentType });
    });
  });
}

async function downloadCosVideoSourceToFile(key, filePath) {
  const metadata = await cosObjectMetadata(key);
  const client = getCosClient("download");
  const output = createWriteStream(filePath, { flags: "wx", mode: 0o600 });
  await new Promise((resolvePromise, rejectPromise) => {
    let callbackFinished = false;
    let streamFinished = false;
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      if (error) {
        settled = true;
        output.destroy();
        rejectPromise(error);
        return;
      }
      if (!callbackFinished || !streamFinished) return;
      settled = true;
      resolvePromise();
    };
    output.once("finish", () => {
      streamFinished = true;
      finish();
    });
    output.once("error", (error) => finish(error));
    client.getObject({
      Bucket: cosConfig.bucket,
      Region: cosConfig.region,
      Key: key,
      Headers: {},
      Output: output,
    }, (error) => {
      if (error) {
        const next = new Error("视频源文件下载失败");
        next.statusCode = Number(error.statusCode || error.status) === 404 ? 404 : 502;
        finish(next);
        return;
      }
      callbackFinished = true;
      finish();
    });
  });
  const downloaded = await assertVideoDerivativeSourceFile(filePath);
  if (downloaded.size !== metadata.contentLength) {
    const error = new Error("视频源文件下载不完整");
    error.statusCode = 502;
    throw error;
  }
}

async function generateVideoDerivatives(descriptor, paths, options = {}) {
  const derivativeRoot = join(uploadDir, VIDEO_DERIVATIVE_DIRECTORY);
  await mkdir(derivativeRoot, { recursive: true });
  const tempDir = await mkdtemp(join(derivativeRoot, ".job-"));
  const tempPreviewPath = join(tempDir, "preview.mp4");
  const tempPosterPath = join(tempDir, "poster.jpg");
  let inputPath = String(options.sourcePath ?? "").trim();
  try {
    if (inputPath) {
      await assertVideoDerivativeSourceFile(inputPath);
    } else if (descriptor.type === "local") {
      inputPath = descriptor.localPath;
      await assertVideoDerivativeSourceFile(inputPath);
    } else if (descriptor.type === "cos") {
      inputPath = join(tempDir, `source${extname(descriptor.cosKey) || ".mp4"}`);
      await downloadCosVideoSourceToFile(descriptor.cosKey, inputPath);
    } else {
      const error = new Error("视频源地址无效");
      error.statusCode = 400;
      throw error;
    }

    try {
      await execFileAsync(FFMPEG_PATH, videoDerivativeFfmpegArgs(
        inputPath,
        tempPreviewPath,
        tempPosterPath,
        {
          durationSeconds: VIDEO_PREVIEW_DURATION_SECONDS,
          maxEdge: VIDEO_PREVIEW_MAX_EDGE,
          framesPerSecond: VIDEO_PREVIEW_FPS,
          bitrateKbps: VIDEO_PREVIEW_BITRATE_KBPS,
          threads: VIDEO_TRANSCODE_THREADS,
        },
      ), {
        timeout: VIDEO_PREVIEW_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });
    } catch (cause) {
      console.warn("Video derivative ffmpeg failed for cache ", diagnosticCode(cause));
      const error = new Error("视频预览生成失败");
      error.statusCode = 502;
      throw error;
    }

    const generated = {
      posterPath: tempPosterPath,
      previewPath: tempPreviewPath,
    };
    if (!await videoDerivativesReady(generated)) {
      const error = new Error("视频预览生成结果无效");
      error.statusCode = 502;
      throw error;
    }

    await Promise.all([
      mkdir(join(uploadDir, VIDEO_DERIVATIVE_DIRECTORY, "posters"), { recursive: true }),
      mkdir(join(uploadDir, VIDEO_DERIVATIVE_DIRECTORY, "previews"), { recursive: true }),
    ]);
    await rename(tempPosterPath, paths.posterPath);
    await rename(tempPreviewPath, paths.previewPath);
    return paths;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function ensureVideoDerivatives(sourceValue, options = {}) {
  const descriptor = videoDerivativeSourceDescriptor(sourceValue);
  if (!descriptor) {
    const error = new Error("视频预览来源无效");
    error.statusCode = 400;
    throw error;
  }
  const paths = videoDerivativePaths(descriptor);
  if (await videoDerivativesReady(paths)) return paths;

  const recentFailure = videoDerivativeFailures.get(paths.cacheId);
  if (recentFailure && recentFailure.retryAfter > Date.now()) {
    const error = new Error("视频预览正在等待重试");
    error.statusCode = 503;
    throw error;
  }
  if (recentFailure) videoDerivativeFailures.delete(paths.cacheId);

  const existingJob = videoDerivativeJobs.get(paths.cacheId);
  if (existingJob) return await existingJob;

  const job = (async () => {
    const release = await videoPreviewLimiter.acquire();
    try {
      // A queued sibling process may have finished while this task waited.
      if (await videoDerivativesReady(paths)) return paths;
      const generated = await generateVideoDerivatives(descriptor, paths, options);
      videoDerivativeFailures.delete(paths.cacheId);
      return generated;
    } catch (error) {
      videoDerivativeFailures.delete(paths.cacheId);
      videoDerivativeFailures.set(paths.cacheId, {
        retryAfter: Date.now() + VIDEO_DERIVATIVE_FAILURE_BACKOFF_MS,
      });
      while (videoDerivativeFailures.size > MAX_VIDEO_DERIVATIVE_FAILURES) {
        const oldestKey = videoDerivativeFailures.keys().next().value;
        if (oldestKey === undefined) break;
        videoDerivativeFailures.delete(oldestKey);
      }
      throw error;
    } finally {
      release();
    }
  })();
  videoDerivativeJobs.set(paths.cacheId, job);
  job.then(
    () => videoDerivativeJobs.delete(paths.cacheId),
    () => videoDerivativeJobs.delete(paths.cacheId),
  );
  return await job;
}

async function generateVideoPlayback(descriptor, paths, options = {}) {
  const derivativeRoot = join(uploadDir, VIDEO_DERIVATIVE_DIRECTORY);
  await mkdir(derivativeRoot, { recursive: true });
  const tempDir = await mkdtemp(join(derivativeRoot, ".playback-job-"));
  const tempPlaybackPath = join(tempDir, "playback.mp4");
  let inputPath = String(options.sourcePath ?? "").trim();
  try {
    if (inputPath) {
      await assertVideoDerivativeSourceFile(inputPath);
    } else if (descriptor.type === "local") {
      inputPath = descriptor.localPath;
      await assertVideoDerivativeSourceFile(inputPath);
    } else if (descriptor.type === "cos") {
      inputPath = join(tempDir, `source${extname(descriptor.cosKey) || ".mp4"}`);
      await downloadCosVideoSourceToFile(descriptor.cosKey, inputPath);
    } else {
      const error = new Error("视频源地址无效");
      error.statusCode = 400;
      throw error;
    }

    let audioStreamIndex;
    try {
      const selectedAudio = selectWechatAudioStream(await probeVideoFile(inputPath));
      audioStreamIndex = selectedAudio ? selectedAudio.index : null;
    } catch (error) {
      // A failed probe can still be encoded with ffmpeg's optional first audio.
      console.warn("Video playback probe failed for cache ", diagnosticCode(error));
    }
    try {
      await execFileAsync(FFMPEG_PATH, videoPlaybackFfmpegArgs(inputPath, tempPlaybackPath, {
        audioStreamIndex,
        threads: VIDEO_TRANSCODE_THREADS,
      }), {
        timeout: VIDEO_PLAYBACK_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });
    } catch (cause) {
      console.warn("Video playback ffmpeg failed for cache ", diagnosticCode(cause));
      const error = new Error("视频播放副本生成失败");
      error.statusCode = 502;
      throw error;
    }
    if (!await videoDerivativeFileReady(tempPlaybackPath, VIDEO_DERIVATIVE_KINDS.playback)) {
      const error = new Error("视频播放副本生成结果无效");
      error.statusCode = 502;
      throw error;
    }
    await mkdir(join(uploadDir, VIDEO_DERIVATIVE_DIRECTORY, "playbacks"), { recursive: true });
    await rename(tempPlaybackPath, paths.playbackPath);
    return paths;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function ensureVideoPlayback(sourceValue, options = {}) {
  const descriptor = videoDerivativeSourceDescriptor(sourceValue);
  if (!descriptor) {
    const error = new Error("视频播放来源无效");
    error.statusCode = 400;
    throw error;
  }
  const paths = videoDerivativePaths(descriptor);
  if (await videoDerivativeFileReady(paths.playbackPath, VIDEO_DERIVATIVE_KINDS.playback)) return paths;

  const recentFailure = videoPlaybackFailures.get(paths.cacheId);
  if (recentFailure && recentFailure.retryAfter > Date.now()) {
    const error = new Error("视频播放副本正在等待重试");
    error.statusCode = 503;
    throw error;
  }
  if (recentFailure) videoPlaybackFailures.delete(paths.cacheId);
  const existingJob = videoPlaybackJobs.get(paths.cacheId);
  if (existingJob) return await existingJob;

  const job = (async () => {
    const release = await videoPreviewLimiter.acquire();
    try {
      if (await videoDerivativeFileReady(paths.playbackPath, VIDEO_DERIVATIVE_KINDS.playback)) return paths;
      const generated = await generateVideoPlayback(descriptor, paths, options);
      videoPlaybackFailures.delete(paths.cacheId);
      return generated;
    } catch (error) {
      videoPlaybackFailures.delete(paths.cacheId);
      videoPlaybackFailures.set(paths.cacheId, {
        retryAfter: Date.now() + VIDEO_DERIVATIVE_FAILURE_BACKOFF_MS,
      });
      while (videoPlaybackFailures.size > MAX_VIDEO_DERIVATIVE_FAILURES) {
        const oldestKey = videoPlaybackFailures.keys().next().value;
        if (oldestKey === undefined) break;
        videoPlaybackFailures.delete(oldestKey);
      }
      throw error;
    } finally {
      release();
    }
  })();
  videoPlaybackJobs.set(paths.cacheId, job);
  job.then(
    () => videoPlaybackJobs.delete(paths.cacheId),
    () => videoPlaybackJobs.delete(paths.cacheId),
  );
  return await job;
}

function scheduleVideoDerivativeGeneration(source, sourcePath, cleanupDir = "") {
  setImmediate(() => {
    void (async () => {
      try {
        // Keep the shared upload source until both independent jobs finish.
        // A short-preview failure must not suppress full-length playback.
        for (const generate of [ensureVideoDerivatives, ensureVideoPlayback]) {
          try {
            await generate(source, { sourcePath });
          } catch (error) {
            console.warn("Video derivative generation deferred", diagnosticCode(error));
          }
        }
      } finally {
        if (cleanupDir) {
          await rm(cleanupDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    })();
  });
}

async function sendVideoDerivativeFile(req, res, filePath, kind, cacheControl) {
  const info = await stat(filePath);
  const requestedRange = normalizeSingleByteRange(req.headers.range);
  if (!requestedRange.valid) {
    res.writeHead(416, {
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes */${info.size}`,
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }

  let start = 0;
  let end = info.size - 1;
  let statusCode = 200;
  if (requestedRange.present) {
    const match = requestedRange.value.match(/^bytes=(\d*)-(\d*)$/);
    if (match?.[1]) start = Number(match[1]);
    if (match?.[2]) end = Number(match[2]);
    if (!match?.[1] && match?.[2]) {
      const suffixLength = Number(match[2]);
      start = Math.max(0, info.size - suffixLength);
      end = info.size - 1;
    }
    if (
      !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end < start || start >= info.size
    ) {
      res.writeHead(416, {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${info.size}`,
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }
    end = Math.min(end, info.size - 1);
    statusCode = 206;
  }

  const contentLength = Math.max(0, end - start + 1);
  res._logicalResponseBytes = req.method === "HEAD" ? 0 : contentLength;
  res.writeHead(statusCode, {
    "Content-Type": kind === VIDEO_DERIVATIVE_KINDS.poster ? "image/jpeg" : "video/mp4",
    "Content-Length": String(contentLength),
    "Cache-Control": cacheControl,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    ...(statusCode === 206 ? { "Content-Range": `bytes ${start}-${end}/${info.size}` } : {}),
  });
  if (req.method === "HEAD" || contentLength === 0) {
    res.end();
    return;
  }
  await pipeline(createReadStream(filePath, { start, end }), res);
}

async function externalizeDataUrl(value) {
  const match = typeof value === "string"
    ? value.match(/^data:([^;,]+);base64,(.+)$/)
    : null;
  if (!match) return value;

  const [, rawMime, encoded] = match;
  const mime = normalizeMediaMime(rawMime);
  const buffer = Buffer.from(encoded, "base64");
  if (isSupportedImageMime(mime)) {
    validateImageUploadBuffer(buffer, mime);
  } else if (!SUPPORTED_VIDEO_MIMES.has(mime)) {
    const error = new Error("仅支持安全的图片或视频格式");
    error.statusCode = 400;
    throw error;
  }
  const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 24);
  const ext = extensionForMime(mime);
  if (cosReady()) {
    const typeFolder = String(mime).startsWith("video/") ? "videos" : "images";
    const cosUrl = await uploadBufferToCos(
      buffer,
      mime,
      prefixedCosKey("auto", typeFolder, `${hash}${ext}`)
    );
    if (cosUrl) return cosUrl;
  }
  const folder = join(uploadDir, "auto");
  const fileName = `${hash}${ext}`;
  const filePath = join(folder, fileName);
  await mkdir(folder, { recursive: true });
  if (!existsSync(filePath)) {
    await writeFile(filePath, buffer);
  }
  return `/uploads/auto/${fileName}`;
}

async function externalizeLocalUploadUrl(value) {
  const filePath = localUploadPathFromUrl(value);
  if (!filePath || !cosReady()) return value;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return value;
    const buffer = await readFile(filePath);
    const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 24);
    const ext = extname(filePath) || ".bin";
    const mime = mimeForExtension(ext);
    const typeFolder = mime.startsWith("video/") ? "videos" : "images";
    return await uploadBufferToCos(
      buffer,
      mime,
      prefixedCosKey("migrated", typeFolder, `${hash}${ext.toLowerCase()}`)
    ) || value;
  } catch (error) {
    console.warn("Failed to migrate local upload to COS", diagnosticCode(error));
    return value;
  }
}

function normalizeUploadMime(value, filename = "") {
  const mime = String(value ?? "").split(";", 1)[0].trim().toLowerCase();
  if (mime && mime !== "application/octet-stream") return mime;
  const decodedName = decodeURIComponent(String(filename || ""));
  const inferred = mimeForExtension(extname(decodedName));
  return inferred === "application/octet-stream" ? mime : inferred;
}

async function uploadOriginalMedia(buffer, mime, options = {}) {
  let mediaBuffer = buffer;
  let mediaMime = mime;
  if (TRANSCODE_VIDEO_UPLOADS && String(mime).startsWith("video/")) {
    mediaBuffer = await transcodeVideoToWechatMp4(buffer, mime, options);
    mediaMime = "video/mp4";
  }
  const hash = createHash("sha256").update(mediaBuffer).digest("hex").slice(0, 24);
  const ext = extensionForMime(mediaMime);
  const typeFolder = mediaMime.startsWith("video/") ? "videos" : "images";
  const fileName = `${hash}${ext}`;
  if (cosReady()) {
    const cosUrl = await uploadBufferToCos(
      mediaBuffer,
      mediaMime,
      prefixedCosKey("original", typeFolder, fileName)
    );
    if (cosUrl) return cosUrl;
  }

  const folder = join(uploadDir, "original", typeFolder);
  const filePath = join(folder, fileName);
  await mkdir(folder, { recursive: true });
  if (!existsSync(filePath)) {
    await writeFile(filePath, mediaBuffer);
  }
  return `/uploads/original/${typeFolder}/${fileName}`;
}

async function externalizeDataUrls(value) {
  if (typeof value === "string") {
    const dataUrl = await externalizeDataUrl(value);
    return externalizeLocalUploadUrl(dataUrl);
  }
  if (Array.isArray(value)) {
    const next = [];
    for (const item of value) next.push(await externalizeDataUrls(item));
    return next;
  }
  if (value && typeof value === "object") {
    const next = {};
    for (const [key, item] of Object.entries(value)) {
      next[key] = await externalizeDataUrls(item);
    }
    return next;
  }
  return value;
}

async function externalizePersistedUploads() {
  if (detachedHistory) {
    // Keep historical base64 and local upload migration working without
    // materializing the entire collection. Do file I/O outside the writer lock.
    const candidates = await pool.query(
      `SELECT position,record FROM app_bio_records WHERE state_id=$1 AND
       (record::text LIKE '%"data:%;base64,%' OR ($2::boolean AND record::text LIKE '%"/uploads/%'))`,
      [stateId, Boolean(cosReady())]);
    const updates = [];
    for (const row of candidates.rows) {
      const next = await externalizeDataUrls(row.record);
      if (JSON.stringify(next) !== JSON.stringify(row.record)) updates.push({ ...row, next });
    }
    if (updates.length) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM app_state WHERE id=$1 FOR UPDATE", [stateId]);
        for (const row of updates) {
          const change = await client.query(
            "UPDATE app_bio_records SET record=$3::jsonb WHERE state_id=$1 AND position=$2 AND record=$4::jsonb",
            [stateId, row.position, JSON.stringify(row.next), JSON.stringify(row.record)]);
          if (change.rowCount !== 1) throw new Error("迁移附件时维护历史已变化，请重试");
        }
        await client.query("UPDATE app_state SET updated_at=now() WHERE id=$1", [stateId]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
    }
  }
  if (!await migrateCoreUploads(pool, stateId, cosReady(), externalizeDataUrls)) return;
  console.log(cosReady()
    ? "Migrated embedded/local uploads from PostgreSQL state to COS"
    : "Externalized embedded base64 uploads from PostgreSQL state"
  );
}

async function backfillDailyLogBioRecords() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (detachedHistory) {
      const preview = await readStartupSection(client, stateId, "daily");
      const pending = Array.isArray(preview?.logs) && preview.logs.some(log =>
        !Array.isArray(log?.syncedStockItemIds) && !isLegacyRoomId(preview.tankGroups, log?.tankGroupId) &&
        !log?.inheritedTankGroupIds?.length && dailyLogGroupId(preview, log) && log.date && log.action && log.operator);
      if (!pending) {
        await client.query("ROLLBACK");
        return;
      }
    }
    const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
    const state = rows[0]?.data ?? {};
    const logs = Array.isArray(state.logs) ? state.logs : [];
    if (detachedHistory) await loadHistory(client, stateId, state);
    const bioRecords = Array.isArray(state.bioRecords) ? state.bioRecords : [];
    let nextBioRecords = bioRecords;
    let changed = false;
    const nextLogs = logs.map((log) => {
      if (isLegacyRoomId(state.tankGroups, log?.tankGroupId) || log?.inheritedTankGroupIds?.length) return log;
      if (Array.isArray(log?.syncedStockItemIds)) return log;
      const tankGroupId = dailyLogGroupId(state, log);
      if (!tankGroupId || !log?.date || !log?.action || !log?.operator) return log;
      const normalizedLog = {
        id: String(log.id || uid("daily")),
        date: String(log.date),
        tankGroupId,
        ...(log.subTankId ? { subTankId: String(log.subTankId) } : {}),
        ...(Array.isArray(log.photos) ? { photos: log.photos } : {}),
        ...(Array.isArray(log.videos) ? { videos: log.videos } : {}),
        action: String(log.action ?? "").trim(),
        operator: String(log.operator ?? "").trim(),
        notes: String(log.notes ?? "").trim(),
      };
      const synced = syncDailyLogToBioRecords(
        { ...state, bioRecords: nextBioRecords },
        nextBioRecords,
        normalizedLog,
        log
      );
      nextBioRecords = synced.bioRecords;
      changed = true;
      return {
        ...log,
        ...synced.log,
      };
    });

    if (!changed) {
      await client.query("ROLLBACK");
      return;
    }

    const nextState = {
      ...state,
      logs: nextLogs,
      bioRecords: nextBioRecords,
    };
    await client.query(
      "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
      [stateId, JSON.stringify(await splitHistory(client, stateId, state, nextState))]
    );
    await client.query("COMMIT");
    console.log(`Backfilled daily logs into bio records: ${nextBioRecords.length - bioRecords.length} records added`);
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Failed to backfill daily log bio records:", diagnosticCode(error));
  } finally {
    client.release();
  }
}

async function readRawBody(req, maxBytes = Number.POSITIVE_INFINITY) {
  if (Number(req.headers?.["content-length"]) > maxBytes) {
    req.resume?.();
    throw httpError(413, "上传文件过大");
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error("上传文件过大");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readRawBodyToFile(req, filePath, maxBytes = Number.POSITIVE_INFINITY) {
  const declaredLength = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    const error = new Error("上传文件过大");
    error.statusCode = 413;
    throw error;
  }

  const handle = await open(filePath, "wx", 0o600);
  let total = 0;
  try {
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) {
        const error = new Error("上传文件过大");
        error.statusCode = 413;
        throw error;
      }
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
        if (bytesWritten <= 0) throw new Error("上传文件写入失败");
        offset += bytesWritten;
      }
    }
    await handle.sync();
    return total;
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(filePath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function readBody(req, maxBytes = maxJsonBytes) {
  try {
    const buffer = await readRawBody(req, maxBytes);
    return buffer.toString("utf8");
  } catch (error) {
    if (error?.statusCode === 413) req._bodyLimitExceeded = true;
    throw error;
  }
}

async function importLegacyStateIfPresent() {
  const existing = await pool.query("SELECT 1 FROM app_state WHERE id = $1", [stateId]);
  if (detachedHistory && !existing.rowCount) throw new Error("独立存储需要先导入并迁移主数据");
  if (existing.rowCount > 0 || !existsSync(legacyStateFile)) return;

  const legacyState = JSON.parse(await readFile(legacyStateFile, "utf8"));
  await pool.query(
    `INSERT INTO app_state (id, data, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (id) DO NOTHING`,
    [stateId, JSON.stringify(legacyState)]
  );
  console.log(`Imported legacy JSON state from ${legacyStateFile}`);
}

async function migrateLegacyPublicCatalogVisibility() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (detachedHistory && !migrateLegacyPublicCatalogVisibilityState(
      await readStartupSection(client, stateId, "catalog") ?? {}
    ).changed) {
      await client.query("ROLLBACK");
      return;
    }
    const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
    const currentState = rows[0]?.data;
    const migration = migrateLegacyPublicCatalogVisibilityState(currentState);
    if (!migration.changed) {
      await client.query("ROLLBACK");
      return;
    }
    await client.query(
      "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
      [stateId, JSON.stringify(migration.state)]
    );
    await client.query("COMMIT");
    console.log(`Migrated legacy public product visibility into fish-list policy: ${migration.migratedProductIds.length}`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Failed to migrate legacy public product visibility:", diagnosticCode(error));
    throw error;
  } finally {
    client.release();
  }
}

async function backfillDefaultSites() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (detachedHistory) {
      const preview = await readStartupSection(client, stateId, "sites");
      if (Number(preview?._siteSchemaVersion) >= 4 &&
          JSON.stringify(preview.sites) === JSON.stringify(getSitesFromState(preview))) {
        await client.query("ROLLBACK");
        return;
      }
    }
    const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
    const state = rows[0]?.data;
    if (!state || typeof state !== "object") {
      await client.query("ROLLBACK");
      return;
    }

    const currentSites = Array.isArray(state.sites) ? state.sites : [];
    const nextSites = getSitesFromState(state);
    const siteSchemaVersion = Number(state._siteSchemaVersion ?? 0);
    const withLegacyDefaultSite = (records) => (Array.isArray(records) ? records : []).map((record) =>
      String(record?.siteId ?? "").trim()
        ? record
        : { ...record, siteId: DEFAULT_SITE_ID }
    );
    const nextTankGroups = siteSchemaVersion >= 4
      ? state.tankGroups
      : withLegacyDefaultSite(state.tankGroups);
    const nextBatches = siteSchemaVersion >= 4
      ? state.batches
      : withLegacyDefaultSite(state.batches);
    const knownSiteIds = new Set(nextSites.map((site) => String(site?.id ?? "").trim()).filter(Boolean));
    const nextOrders = siteSchemaVersion >= 4
      ? state.orders
      : (Array.isArray(state.orders) ? state.orders : []).map((order) => {
          if (String(order?.siteId ?? "").trim()) return order;
          const relatedShipmentSites = new Set((Array.isArray(state.shipments) ? state.shipments : [])
            .filter((shipment) => String(shipment?.orderId ?? "").trim() === String(order?.id ?? "").trim())
            .map((shipment) => String(shipment?.siteId ?? "").trim())
            .filter((siteId) => knownSiteIds.has(siteId)));
          const relatedSiteId = relatedShipmentSites.size === 1 ? [...relatedShipmentSites][0] : "";
          return { ...order, siteId: relatedSiteId || DEFAULT_SITE_ID };
        });
    const nextStock = siteSchemaVersion >= 4
      ? state.stock
      : (Array.isArray(state.stock) ? state.stock : []).map((item) => {
          if (String(item?.siteId ?? "").trim()) return item;
          const groupMatches = (Array.isArray(nextTankGroups) ? nextTankGroups : []).filter((group) =>
            (Array.isArray(group?.subTanks) ? group.subTanks : [])
              .some((tank) => String(tank?.id ?? "") === String(item?.subTankId ?? ""))
          );
          const batchMatches = (Array.isArray(nextBatches) ? nextBatches : []).filter((batch) =>
            String(batch?.id ?? "") === String(item?.batchId ?? "")
          );
          const groupSiteId = groupMatches.length === 1 ? String(groupMatches[0]?.siteId ?? "").trim() : "";
          const batchSiteId = batchMatches.length === 1 ? String(batchMatches[0]?.siteId ?? "").trim() : "";
          const siteId = knownSiteIds.has(groupSiteId)
            ? groupSiteId
            : knownSiteIds.has(batchSiteId)
              ? batchSiteId
              : DEFAULT_SITE_ID;
          return { ...item, siteId };
        });
    const nextShipments = siteSchemaVersion >= 4
      ? state.shipments
      : (Array.isArray(state.shipments) ? state.shipments : []).map((shipment) => {
          if (String(shipment?.siteId ?? "").trim()) return shipment;
          const orderMatches = (Array.isArray(nextOrders) ? nextOrders : []).filter((order) =>
            String(order?.id ?? "").trim() === String(shipment?.orderId ?? "").trim()
          );
          const orderSiteId = orderMatches.length === 1 ? String(orderMatches[0]?.siteId ?? "").trim() : "";
          return { ...shipment, siteId: orderSiteId || DEFAULT_SITE_ID };
        });
    const sitesChanged = JSON.stringify(currentSites) !== JSON.stringify(nextSites);
    const scopedRecordsChanged = siteSchemaVersion < 4 && (
      JSON.stringify(state.tankGroups ?? []) !== JSON.stringify(nextTankGroups ?? []) ||
      JSON.stringify(state.batches ?? []) !== JSON.stringify(nextBatches ?? []) ||
      JSON.stringify(state.orders ?? []) !== JSON.stringify(nextOrders ?? []) ||
      JSON.stringify(state.stock ?? []) !== JSON.stringify(nextStock ?? []) ||
      JSON.stringify(state.shipments ?? []) !== JSON.stringify(nextShipments ?? [])
    );
    if (!sitesChanged && !scopedRecordsChanged && siteSchemaVersion >= 4) {
      await client.query("ROLLBACK");
      return;
    }

    await client.query(
      `UPDATE app_state
       SET data = jsonb_set(
         jsonb_set(
           jsonb_set(
             jsonb_set(
               jsonb_set(
                 jsonb_set(
                   jsonb_set(data, '{sites}', $2::jsonb, true),
                   '{tankGroups}', $3::jsonb, true
                 ),
                 '{batches}', $4::jsonb, true
               ),
               '{orders}', $5::jsonb, true
             ),
             '{stock}', $6::jsonb, true
           ),
           '{shipments}', $7::jsonb, true
         ),
         '{_siteSchemaVersion}', '4'::jsonb, true
       ), updated_at = now()
       WHERE id = $1`,
      [
        stateId,
        JSON.stringify(nextSites),
        JSON.stringify(nextTankGroups ?? []),
        JSON.stringify(nextBatches ?? []),
        JSON.stringify(nextOrders ?? []),
        JSON.stringify(nextStock ?? []),
        JSON.stringify(nextShipments ?? []),
      ]
    );
    await client.query("COMMIT");
    console.log(`Backfilled default sites and legacy site ownership: ${nextSites.map((site) => site.name).join(", ")}`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Failed to backfill default sites:", diagnosticCode(error));
    throw error;
  } finally {
    client.release();
  }
}

async function backfillPersonnelProfiles() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (detachedHistory && Number((await readStartupSection(client, stateId, "profiles"))?._personnelSchemaVersion) >= 3) {
      await client.query("ROLLBACK");
      return;
    }
    const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
    const state = rows[0]?.data;
    if (!state || typeof state !== "object" || !Array.isArray(state.personnel)) {
      await client.query("ROLLBACK");
      return;
    }
    if (Number(state._personnelSchemaVersion ?? 0) >= 3) {
      await client.query("ROLLBACK");
      return;
    }

    const sites = getSitesFromState(state);
    const allSiteIds = sites.map((site) => site.id);
    const usedPersonnelNos = new Set(state.personnel
      .map((person) => String(person?.personnelNo ?? "").trim()).filter(Boolean));
    const claimedPersonnelNos = new Set();
    let sequence = 1;
    const allocatePersonnelNo = () => {
      while (usedPersonnelNos.has(`RY-${String(sequence).padStart(4, "0")}`)) sequence += 1;
      const value = `RY-${String(sequence).padStart(4, "0")}`;
      usedPersonnelNos.add(value);
      sequence += 1;
      return value;
    };

    const nextPersonnel = state.personnel.map((person) => {
      if (!person || typeof person !== "object") return person;
      const { birthDate: legacyBirthDate, ...legacyPerson } = person;
      const username = String(person.username ?? "").trim();
      const resigned = isPersonnelResigned(person);
      const accountEnabled = Boolean(username) && !resigned && person.accountEnabled !== false;
      const accessRole = username ? normalizeAccountRole(person.accessRole) : "staff";
      let visibleSiteIds = accessRole === "admin" ? [] : normalizeVisibleSiteIds(person.visibleSiteIds, sites);
      // Before this migration an empty staff scope meant all sites. Persist that legacy
      // meaning explicitly so all future empty scopes can safely fail closed.
      if (!isInventoryOnly(person) && accountEnabled && accessRole === "staff" && visibleSiteIds.length === 0) {
        visibleSiteIds = [...allSiteIds];
      }
      const existingPersonnelNo = String(person.personnelNo ?? "").trim();
      const personnelNo = existingPersonnelNo && !claimedPersonnelNos.has(existingPersonnelNo)
        ? existingPersonnelNo
        : allocatePersonnelNo();
      claimedPersonnelNos.add(personnelNo);
      return {
        ...legacyPerson,
        personnelNo,
        username,
        sessionVersion: sessionVersionForAccount(person),
        accountEnabled,
        accessRole,
        visibleSiteIds,
        siteIds: normalizeVisibleSiteIds(person.siteIds, sites),
        employmentStatus: resigned ? "resigned" : "active",
        nativePlace: String(person.nativePlace ?? ""),
        birthMonth: String(person.birthMonth ?? legacyBirthDate ?? "").slice(0, 7),
        educationLevel: String(person.educationLevel ?? ""),
        idCardFrontAttachment: person.idCardFrontAttachment ?? null,
        idCardBackAttachment: person.idCardBackAttachment ?? null,
        educationProofAttachment: person.educationProofAttachment ?? null,
        profileRevision: profileRevisionForPersonnel(person),
        permissions: !username
          ? emptyPermissionsValue()
          : accessRole === "admin"
          ? fullPermissionsValue()
          : permissionsForAccountRole(accessRole, accessRole === "finance"
            ? normalizePermissionsForStorage(person.permissions)
            : normalizeLegacyPermissionsForStorage(person.permissions)),
      };
    });
    const nextOrders = backfillOrderContactPersonnelIds(nextPersonnel, state.orders);
    await client.query(
      "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
      [stateId, JSON.stringify({
        ...state,
        personnel: nextPersonnel,
        orders: nextOrders,
        personnelProfileRequests: currentPersonnelProfileRequests(state),
        personnelPrivateAttachments: currentPersonnelPrivateAttachments(state),
        retiredPersonnelUsernames: Array.isArray(state.retiredPersonnelUsernames) ? state.retiredPersonnelUsernames : [],
        _personnelSchemaVersion: 3,
      })]
    );
    await client.query("COMMIT");
    const linkedOrderCount = nextOrders.filter((order, index) =>
      String(order?.contactPersonnelId ?? "") !== String(state.orders?.[index]?.contactPersonnelId ?? "")
    ).length;
    console.log(`Backfilled ${nextPersonnel.length} personnel profile(s) to schema v3 and linked ${linkedOrderCount} order owner(s)`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function ensurePersonnelSensitiveDataEncryption() {
  if (!personnelDataKeyring) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const state = detachedHistory ? await readStartupSection(client, stateId, "sensitive")
      : (await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId])).rows[0]?.data;
    if (!state || typeof state !== "object" || !Array.isArray(state.personnel)) {
      await client.query("ROLLBACK");
      return;
    }
    let changed = state._personnelSensitiveEncryptionKid !== personnelDataKeyring.activeKid;
    const nextPersonnel = state.personnel.map((person) => {
      if (!person || typeof person !== "object" || !String(person.id ?? "").trim()) return person;
      const nextPerson = rewrapPersonnelSensitiveFields(person, personnelDataKeyring);
      if (!changed && ["idCardNo", "bankAccountName", "bankAccountNo", "bankName"].some(
        (field) => String(nextPerson[field] ?? "") !== String(person[field] ?? "")
      )) changed = true;
      return nextPerson;
    });
    const nextPersonnelProfileRequests = currentPersonnelProfileRequests(state).map((request) => {
      if (!request || typeof request !== "object" || !String(request.personnelId ?? "").trim()) return request;
      const proposalValues = [request.beforeProfile, request.proposedProfile];
      const needsRewrap = proposalValues.some((profile) =>
        PERSONNEL_PROFILE_SENSITIVE_VALUE_FIELDS.some((field) => {
          const value = String(profile?.[field] ?? "");
          return value && encryptedPersonnelSensitiveValueKid(value) !== personnelDataKeyring.activeKid;
        })
      );
      if (!needsRewrap) return request;
      changed = true;
      return {
        ...request,
        beforeProfile: rewrapPersonnelProfileProposalFields(
          request.beforeProfile,
          request.personnelId,
          personnelDataKeyring
        ),
        proposedProfile: rewrapPersonnelProfileProposalFields(
          request.proposedProfile,
          request.personnelId,
          personnelDataKeyring
        ),
      };
    });
    if (!changed) {
      await client.query("ROLLBACK");
      return;
    }
    const patch = {
      personnel: nextPersonnel,
      personnelProfileRequests: nextPersonnelProfileRequests,
      _personnelSensitiveEncryptionKid: personnelDataKeyring.activeKid,
    };
    if (detachedHistory) await updateStartupSection(client, stateId, "sensitive", patch);
    else await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
      stateId, JSON.stringify({ ...state, ...patch }),
    ]);
    await client.query("COMMIT");
    console.log(`Protected personnel identity and payroll fields with key ${personnelDataKeyring.activeKid}`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function atomicallyReplacePersonnelAttachment(filePath, encryptedBuffer) {
  const temporaryPath = `${filePath}.${randomBytes(12).toString("hex")}.tmp`;
  let handle;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(encryptedBuffer);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporaryPath, filePath);
  } finally {
    await handle?.close().catch(() => undefined);
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

function referencedPersonnelAttachmentIds(state = {}) {
  const current = new Map();
  for (const person of Array.isArray(state.personnel) ? state.personnel : []) {
    for (const field of PERSONNEL_PROFILE_ATTACHMENT_FIELDS) {
      const id = String(person?.[field]?.id ?? "").trim();
      if (id) current.set(id, {
        personnelId: String(person?.id ?? ""),
        kind: attachmentKindForPersonnelProfileField(field),
      });
    }
  }
  const requests = new Map();
  for (const request of currentPersonnelProfileRequests(state)) {
    if (!["pending", "rejected"].includes(String(request?.status ?? ""))) continue;
    const profile = decryptPersonnelProfileProposalFields(
      request.proposedProfile,
      request.personnelId,
      personnelDataKeyring
    );
    for (const field of PERSONNEL_PROFILE_ATTACHMENT_FIELDS) {
      const id = String(profile?.[field]?.id ?? "").trim();
      if (id) requests.set(`${String(request?.id ?? "")}\0${id}`, {
        requestId: String(request?.id ?? ""),
        requestStatus: String(request?.status ?? ""),
        personnelId: String(request?.personnelId ?? ""),
        kind: attachmentKindForPersonnelProfileField(field),
      });
    }
  }
  return { current, requests };
}

async function ensurePersonnelPrivateAttachmentLifecycleAndEncryption() {
  const client = await pool.connect();
  let removedIds = [];
  try {
    await mkdir(join(uploadDir, PERSONNEL_PRIVATE_ATTACHMENT_DIRECTORY), { recursive: true });
    await client.query("BEGIN");
    const state = detachedHistory ? await readStartupSection(client, stateId, "attachments")
      : (await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId])).rows[0]?.data;
    if (!state || typeof state !== "object") {
      await client.query("ROLLBACK");
      return;
    }
    const now = new Date();
    const personnelIds = new Set((Array.isArray(state.personnel) ? state.personnel : [])
      .map((person) => String(person?.id ?? "")).filter(Boolean));
    const referenced = referencedPersonnelAttachmentIds(state);
    const retained = [];
    for (const rawReference of currentPersonnelPrivateAttachments(state)) {
      const reference = normalizePersonnelAttachmentLifecycle(rawReference, now);
      const id = String(reference?.id ?? "").trim();
      const personnelId = String(reference?.personnelId ?? "").trim();
      const kind = String(reference?.kind ?? "").trim();
      const status = String(reference?.status ?? "").trim();
      const currentReference = referenced.current.get(id);
      const requestReference = referenced.requests.get(`${String(reference?.profileRequestId ?? "")}\0${id}`);
      const validCurrent = status === "approved" &&
        currentReference?.personnelId === personnelId && currentReference?.kind === kind;
      const validPending = status === "pending" &&
        requestReference?.requestStatus === "pending" &&
        requestReference?.personnelId === personnelId && requestReference?.kind === kind &&
        requestReference?.requestId === String(reference?.profileRequestId ?? "");
      const validRejected = status === "rejected" &&
        requestReference?.requestStatus === "rejected" &&
        requestReference?.personnelId === personnelId && requestReference?.kind === kind &&
        requestReference?.requestId === String(reference?.profileRequestId ?? "");
      const validDraft = status === "draft" &&
        String(reference?.uploadedByPersonnelId ?? "") === personnelId;
      if (!id || !personnelIds.has(personnelId) || (!validCurrent && !validPending && !validRejected && !validDraft)) {
        continue;
      }
      retained.push(reference);
    }
    const retainedIds = new Set(retained.map((reference) => String(reference.id)));
    removedIds = currentPersonnelPrivateAttachments(state)
      .map((reference) => String(reference?.id ?? ""))
      .filter((id) => id && !retainedIds.has(id));
    if (retained.length > 0 && !personnelDataKeyring) {
      throw new Error("存在人员私密附件，但人员敏感信息加密密钥未配置");
    }
    for (const reference of retained) {
      const filePath = privatePersonnelAttachmentPath(uploadDir, reference.id);
      const encrypted = await readFile(filePath);
      if (personnelAttachmentCiphertextKid(encrypted) === personnelDataKeyring.activeKid) {
        decryptPersonnelAttachmentBuffer(encrypted, {
          attachmentId: reference.id,
          personnelId: reference.personnelId,
          kind: reference.kind,
          keyring: personnelDataKeyring,
        });
        continue;
      }
      const rewrapped = rewrapPersonnelAttachmentBuffer(encrypted, {
        attachmentId: reference.id,
        personnelId: reference.personnelId,
        kind: reference.kind,
        keyring: personnelDataKeyring,
      });
      await atomicallyReplacePersonnelAttachment(filePath, rewrapped);
    }
    const patch = {
      personnelPrivateAttachments: retained,
      _personnelPrivateAttachmentEncryptionKid: personnelDataKeyring?.activeKid ?? "",
    };
    // Still validate encrypted files on each boot. Avoid rewriting the whole
    // state (and bumping the revision) for a registry that is already current.
    if (detachedHistory) {
      if (patch._personnelPrivateAttachmentEncryptionKid !== state._personnelPrivateAttachmentEncryptionKid ||
          !isDeepStrictEqual(retained, state.personnelPrivateAttachments)) {
        await updateStartupSection(client, stateId, "attachments", patch);
      }
    } else {
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId, JSON.stringify({ ...state, ...patch }),
      ]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  // Only remove IDs that were present and proven unreferenced while holding the
  // row lock. Never sweep unknown files here: another instance may have written
  // a new encrypted file and still be waiting to commit its registry record.
  await removePersonnelAttachmentFiles(removedIds);
}

async function initializeSchema() {
    const revisionMigrationClient = await pool.connect();
    try {
      await revisionMigrationClient.query("BEGIN");
      // Serialize concurrent new instances and hold the table exclusively from
      // ALTER through trigger installation. Existing instances may finish an
      // in-flight write before this lock, but no write can slip through the
      // revision-less migration window or race the sequence alignment.
      await revisionMigrationClient.query(
        "SELECT pg_advisory_xact_lock(hashtext('fishroom'), hashtext('app_state_revision_v1'))"
      );
      await revisionMigrationClient.query(STAFF_SCHEDULE_SCHEMA);
      await revisionMigrationClient.query(TRANSFER_SLIP_SCHEMA);
      await revisionMigrationClient.query(GALLERY_SCHEMA);
      await revisionMigrationClient.query("CREATE SEQUENCE IF NOT EXISTS app_state_revision_seq");
      await revisionMigrationClient.query(`
        CREATE TABLE IF NOT EXISTS app_state (
          id TEXT PRIMARY KEY,
          data JSONB NOT NULL,
          revision BIGINT NOT NULL DEFAULT nextval('app_state_revision_seq'),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
      await revisionMigrationClient.query(`
        ALTER TABLE app_state
        ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT nextval('app_state_revision_seq')
      `);
      await revisionMigrationClient.query("LOCK TABLE app_state IN ACCESS EXCLUSIVE MODE");
      const storageMode = await revisionMigrationClient.query(`
        SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app_state'::regclass
          AND conname='app_state_history_detached') AS detached`);
      if (Boolean(storageMode.rows[0]?.detached) !== detachedHistory) {
        throw new Error("鱼只维护记录存储方式与数据库不一致，请核对 FISHROOM_BIO_STORAGE 及迁移状态");
      }
      await revisionMigrationClient.query("DROP TRIGGER IF EXISTS app_state_revision_trigger ON app_state");
      await revisionMigrationClient.query(`
        CREATE OR REPLACE FUNCTION bump_app_state_revision()
        RETURNS trigger AS $$
        BEGIN
          IF TG_OP = 'UPDATE' OR NEW.revision IS NULL OR NEW.revision <= 0 THEN
            NEW.revision := nextval('app_state_revision_seq');
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql
      `);
      await revisionMigrationClient.query(`
        SELECT setval(
          'app_state_revision_seq',
          GREATEST(
            (SELECT COALESCE(MAX(revision), 0) FROM app_state),
            (SELECT last_value FROM app_state_revision_seq),
            1
          ),
          true
        )
      `);
      // Allocate a fresh marker while the table is locked so clients can
      // reliably observe the completed migration even on an existing row.
      await revisionMigrationClient.query(`
        UPDATE app_state
        SET revision = nextval('app_state_revision_seq')
      `);
      await revisionMigrationClient.query(`
        SELECT setval(
          'app_state_revision_seq',
          GREATEST(
            (SELECT COALESCE(MAX(revision), 0) FROM app_state),
            (SELECT last_value FROM app_state_revision_seq),
            1
          ),
          true
        )
      `);
      await revisionMigrationClient.query(`
        CREATE TRIGGER app_state_revision_trigger
        BEFORE INSERT OR UPDATE ON app_state
        FOR EACH ROW EXECUTE FUNCTION bump_app_state_revision()
      `);
      await revisionMigrationClient.query("COMMIT");
    } catch (error) {
      await revisionMigrationClient.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      revisionMigrationClient.release();
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS finance_import_batches (
        id TEXT PRIMARY KEY,
        state_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        imported_by TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        matched_count INTEGER NOT NULL DEFAULT 0,
        unmatched_count INTEGER NOT NULL DEFAULT 0,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        totals JSONB NOT NULL DEFAULT '{}'::jsonb,
        UNIQUE (state_id, site_id, platform, file_hash)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS finance_platform_settlements (
        id TEXT PRIMARY KEY,
        state_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        external_order_no TEXT NOT NULL,
        sub_order_no TEXT NOT NULL DEFAULT '',
        settlement_time TEXT NOT NULL DEFAULT '',
        order_time TEXT NOT NULL DEFAULT '',
        data JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (state_id, site_id, platform, fingerprint)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS finance_platform_settlements_order_idx
      ON finance_platform_settlements (state_id, site_id, platform, external_order_no)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS finance_account_transfers (
        id TEXT PRIMARY KEY,
        state_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        source_account TEXT NOT NULL,
        target_account TEXT NOT NULL,
        expected_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        actual_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        transferred_at TEXT NOT NULL,
        transaction_no TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        import_batch_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        proof JSONB NOT NULL DEFAULT '[]'::jsonb,
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_by TEXT NOT NULL,
        verified_at TIMESTAMPTZ,
        verified_by TEXT NOT NULL DEFAULT ''
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS finance_account_transfers_site_idx
      ON finance_account_transfers (state_id, site_id, transferred_at DESC)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS finance_statement_import_batches (
        id TEXT PRIMARY KEY,
        state_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        payment_method_id TEXT NOT NULL,
        payment_method_name TEXT NOT NULL,
        channel TEXT NOT NULL,
        account TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        imported_by TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        matched_count INTEGER NOT NULL DEFAULT 0,
        unmatched_count INTEGER NOT NULL DEFAULT 0,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        totals JSONB NOT NULL DEFAULT '{}'::jsonb,
        UNIQUE (state_id, site_id, payment_method_id, file_hash)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS finance_payment_statements (
        id TEXT PRIMARY KEY,
        state_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        payment_method_id TEXT NOT NULL,
        payment_method_name TEXT NOT NULL,
        channel TEXT NOT NULL,
        account TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        external_transaction_no TEXT NOT NULL DEFAULT '',
        occurred_at TEXT NOT NULL,
        amount NUMERIC(14, 2) NOT NULL,
        direction TEXT NOT NULL,
        payer_name TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        raw_data JSONB NOT NULL DEFAULT '{}'::jsonb,
        candidate_orders JSONB NOT NULL DEFAULT '[]'::jsonb,
        match_status TEXT NOT NULL DEFAULT 'unmatched',
        match_reason TEXT NOT NULL DEFAULT '',
        matched_order_id TEXT NOT NULL DEFAULT '',
        matched_payment_id TEXT NOT NULL DEFAULT '',
        match_method TEXT NOT NULL DEFAULT '',
        matched_at TIMESTAMPTZ,
        matched_by TEXT NOT NULL DEFAULT '',
        verified_at TIMESTAMPTZ,
        verified_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (state_id, site_id, payment_method_id, fingerprint)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS finance_payment_statements_site_idx
      ON finance_payment_statements (state_id, site_id, occurred_at DESC)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS finance_payment_statements_match_idx
      ON finance_payment_statements (state_id, matched_order_id, match_status)
    `);
    await importLegacyStateIfPresent();
    await migrateLegacyPublicCatalogVisibility();
    await backfillDefaultSites();
    await backfillPersonnelProfiles();
    await ensurePersonnelSensitiveDataEncryption();
    await ensurePersonnelPrivateAttachmentLifecycleAndEncryption();
    await rehashPlaintextPersonnelPasswords();
    await externalizePersistedUploads();
    await backfillDailyLogBioRecords();
    await initializeCustomerService(pool, stateId);
    // Order creation and approval read the active binding while holding the
    // app_state lock. Initialize schemas before acquiring those connections.
    // Cloud test has a private copy of the ledger but no production WeChat credentials.
    // Materialize the same tables before any administrative or balance reads there.
    if (miniProgramAppId || cloudTestEnabled) await miniMemberships.ensureSchema(miniProgramAuth.ensureSchema);
    else await pool.query(STORED_VALUE_SCHEMA + POINTS_SHOP_SCHEMA + DAILY_CHECKIN_SCHEMA);
    await backfillCustomerApprovals(pool, stateId, Boolean(miniProgramAppId));
}

const handleSchedule = createScheduleHandler({
  pool, stateId, refreshAuth: refreshLockedMutationAuth, sendJson,
  readJson: req => readMembershipBody(req, readBody, 32 * 1024),
});

const handleStoredValue = createStoredValueHandler({
  pool, stateId, hasPermission: hasModulePermission, refreshAuth: refreshLockedMutationAuth, sendJson,
  readJson: req => readMembershipBody(req, readBody, 4096),
  resolveOrder: resolveAuthorizedLockedOrderTarget, amountDue: calcRegisteredAmountDueForOrder, nowInChina: nowDatetimeInChina,
  async commitOrderPayment(client, state, req, order, payment) {
    const nextOrder = { ...order, payments: [...(order.payments ?? []), payment] };
    const notifications = resolveShipmentGateNotifications(currentStationNotifications(state), order.id,
      shipmentPaymentGateForOrder(nextOrder, state.shipments), authenticatedOperator(req));
    const log = createOperationLog(req, "订单管理", "储值抵扣",
      `订单「${order.orderNo || order.id}」储值抵扣 ¥${payment.amount.toFixed(2)}，申请人 ${payment.recordedBy}，审批单 ${payment.storedValueRequestId}`);
    const nextState = await commissionStateForMutation(client, state, {
      ...state, orders: state.orders.map(item => item.id === order.id ? nextOrder : item),
      notifications, operationLogs: pushOperationLog(state.operationLogs, log),
    });
    await client.query("UPDATE app_state SET data=$2::jsonb, updated_at=now() WHERE id=$1", [stateId, JSON.stringify(nextState)]);
  },
});

const handleCustomerService = createCustomerServiceHandler({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedMutationAuth, hasPermission: hasModulePermission,
  isBoundForOrder: miniMemberships.isBoundForOrder, serviceLinkKey: miniMemberships.serviceLinkKey,
  linkedMembers: (client, customerId = null) => miniProgramAppId ? miniMemberships.activeMembers(client, customerId) : [],
  readPoints: miniMemberships.readPoints,
});

const handlePaymentProofApi = createPaymentProofHandler({
  pool, stateId, uploadDir, keyring: personnelDataKeyring, readBody, readRawBody, sendJson,
  refreshAuth: refreshLockedOrderMutationAuth, resolveOrder: resolveAuthorizedLockedOrderTarget,
  hasPermission: hasModulePermission, requirePermission: requireModulePermissionForAuth,
  visibleState: siteVisibilityFilteredState, amountDue: calcRegisteredAmountDueForOrder,
  commissionMutation: commissionStateForMutation, createId: uid, createLog: createOperationLog,
  limiter: newCustomerEvidenceLimiter, ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH, nowInChina: nowDatetimeInChina,
});

const handleTransferDocuments = createTransferDocumentHandler({
  pool, stateId, uploadDir, readBody, readRawBody, sendJson, clientErrorText,
  limiter: newCustomerEvidenceLimiter, ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH,
  authorize(req, state) {
    refreshLockedMaintenanceMutationAuth(req, state);
    requireModulePermissionForAuth(req, "daily", "update");
    return { siteIds: visibleSiteIdsForAccount(req.auth.account, state),
      uploaderId: req.auth.account.id, name: authenticatedOperatorName(req) };
  },
});

const handleMobileMaintenanceHistoryApi = createMobileMaintenanceHistoryHandler({
  pool, stateId, sendJson, refreshAuth: refreshLockedMaintenanceMutationAuth,
  requireSite: requireVisibleSiteForAuth, hasPermission: hasModulePermission,
  sanitizeBioRecords: (req, state, bioRecords) => sanitizeTransferCollectionsForAuth(state, req.auth?.account, { bioRecords }).bioRecords,
});

const handleTankGroupLegacyHistoryApi = createTankGroupLegacyHistoryHandler({
  pool, stateId, sendJson, refreshAuth: refreshLockedMaintenanceMutationAuth,
  requireSite: requireVisibleSiteForAuth, hasPermission: hasModulePermission,
});

const handleTreatmentBucketsApi = createTreatmentBucketsHandler({
  pool, stateId, sendJson, refreshAuth: refreshLockedMaintenanceMutationAuth,
  requireSite: requireVisibleSiteForAuth, hasPermission: hasModulePermission,
  findTank: findSubTank, normalizeSite: normalizeSiteId, shippedIdsFor: shippedOutStockIds, isInTank: isPhysicallyInTank,
});

const handleOffTankTreatmentApi = createOffTankTreatmentHandler({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedMaintenanceMutationAuth,
  requireSite: requireVisibleSiteForAuth, requirePermission: requireModulePermissionForAuth,
  operatorFor: authenticatedOperator, createId: uid, findTank: findSubTank, normalizeSite: normalizeSiteId,
  shippedIdsFor: shippedOutStockIds, isInTank: isPhysicallyInTank,
  sanitizeDelta: sanitizedMaintenanceDeltaForAuth, nowLocal: nowDatetimeInChina, maxOperationLogs: MAX_OPERATION_LOGS,
});

const stockLossService = createStockLossService({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedMaintenanceMutationAuth,
  requireSite: requireVisibleSiteForAuth, hasPermission: hasModulePermission, requirePermission: requireModulePermissionForAuth,
  operatorFor: authenticatedOperator, createId: uid, findTank: findSubTank, normalizeSite: normalizeSiteId,
  shippedIdsFor: shippedOutStockIds, isInTank: isPhysicallyInTank, refreshBatches: refreshBatchStockCounts,
  findOrder: findActiveOrderForStock, sanitizeDelta: sanitizedMaintenanceDeltaForAuth,
  today: todayInChina, nowLocal: nowDatetimeInChina, maxOperationLogs: MAX_OPERATION_LOGS,
});

const handleMaintenanceWorkbenchApi = createMaintenanceWorkbenchHandler({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedMaintenanceMutationAuth,
  requireSite: requireVisibleSiteForAuth, hasPermission: hasModulePermission, nowInChina: nowDatetimeInChina,
});

const handleOrderCareApi = createOrderCareHandler({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedOrderMutationAuth,
  resolveOrder: resolveAuthorizedLockedOrderTarget, hasPermission: hasModulePermission, nowInChina: nowDatetimeInChina,
});

const handleOrderFollowupApi = createOrderFollowupHandler({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedOrderMutationAuth,
  requireSite: requireVisibleSiteForAuth, hasPermission: hasModulePermission, normalizeSiteId, nowInChina: nowDatetimeInChina,
});

const handlePurchaseBatchApi = createPurchaseBatchHandler({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedOrderMutationAuth,
  requireSite: requireVisibleSiteForAuth, requirePermission: requireModulePermissionForAuth,
  hasPermission: hasModulePermission, normalizeSiteId, todayInChina, externalizeDataUrls,
  maxOperationLogs: MAX_OPERATION_LOGS,
});

const handleBatchReceivingApi = createBatchReceivingHandler({
  pool, stateId, readBody, sendJson, refreshAuth: refreshLockedOrderMutationAuth,
  requireSite: requireVisibleSiteForAuth, requirePermission: requireModulePermissionForAuth,
  hasPermission: hasModulePermission, normalizeSiteId, todayInChina, maxOperationLogs: MAX_OPERATION_LOGS,
});

function calculateOrderPoints(order, shipments) {
  const paid = calcAmountPaidForOrder(order);
  const { customerShippingFee } = calculateOrderFeeBreakdown(order, { billableShippingFee: getBillableShippingFeeForOrder(order, shipments) });
  return calculateMembershipOrderPoints(order, shipments, { paid, customerShippingFee });
}

function normalizeGiftPoints(body) {
  const { points } = body;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  const mutationId = typeof body.mutationId === "string" ? body.mutationId.toLowerCase() : "";
  if (!Number.isSafeInteger(points) || points < 1 || points > MAX_GIFT_POINTS) {
    throw new MembershipError(400, "请填写 1 至 1000000 的整数积分");
  }
  if (!reason || [...reason].length > 100 || /[\p{Cc}\p{Cf}]/u.test(reason)) {
    throw new MembershipError(400, "请填写 100 字以内的赠送原因");
  }
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(mutationId)) {
    throw new MembershipError(400, "赠送请求编号无效，请刷新后再试");
  }
  return { mutationId, points, reason };
}

async function manageMiniPoints(client, req, state, customerId, query, gift) {
  const customers = Array.isArray(state.customers) ? state.customers : [];
  if (customerId === null) {
    const byId = mapRecordsById(customers);
    const key = query.trim().slice(0, 100).toLowerCase();
    const linked = await miniMemberships.activeMembers(client);
    const matches = limitMemberMatches(linked.flatMap((member) => {
      const customer = byId.get(member.id);
      if (!customer || (key && ![member.memberNo, member.name, member.reference, customer.name, customer.phone, customer.wechat, customer.douyin]
        .some((value) => String(value ?? "").toLowerCase().includes(key)))) return [];
      const { miniCustomerId: _miniCustomerId, ...publicMember } = member;
      return [{ ...publicMember, customerName: customer.name }];
    }), key, 30);
    const balances = await miniMemberships.readPoints(client, matches.map((member) => member.id));
    return { members: matches.map((member) => ({ ...member, points: balances.get(member.id).points })) };
  }
  const submission = gift ? await miniMemberships.pointRequests.submit(client, {
    ...gift, customerId, customers, requestedById: String(req.auth.account.id), requestedBy: authenticatedOperatorName(req),
  }) : null;
  const matches = customers.filter((customer) => customer?.id === customerId);
  const [member] = await miniMemberships.activeMembers(client, customerId);
  const requests = await miniMemberships.pointRequests.list(client, customerId);
  if (matches.length !== 1 || (!member && !submission?.legacyGift && !requests.length)) throw new MembershipError(404, "该客户尚未关联会员或档案已不可用");
  const { points, giftEntries } = (await miniMemberships.readPoints(client, [customerId])).get(customerId);
  return { member: { id: customerId, name: member?.name ?? matches[0].name, customerName: matches[0].name, reference: member?.reference, memberNo: member?.memberNo, points },
    giftEntries, requests, ...(submission || {}) };
}

function requireMembershipLinkPermission(req) {
  if (canServeSalesCustomers(req.auth?.account, hasModulePermission)) return;
  throw new MembershipError(403, "仅有建单权限的员工或管理员可以处理会员关联");
}

async function handleMembershipCustomerDetail(req, res, url) {
  if (url.pathname !== "/api/customers/mini-memberships/customer-detail") return false;
  const headers = { "Cache-Control": "no-store, private" };
  let client;
  try {
    if (req.method !== "GET") throw httpError(405, "此接口仅用于查看客户资料", "METHOD_NOT_ALLOWED");
    requireMembershipLinkPermission(req);
    if (url.searchParams.getAll("customerId").length !== 1 || url.searchParams.getAll("targetOrderId").length > 1) {
      throw httpError(400, "请选择一个客户档案及历史订单", "MEMBERSHIP_CUSTOMER_DETAIL_QUERY_INVALID");
    }
    client = await pool.connect();
    await client.query("BEGIN");
    const { rows } = await client.query(`SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
      data -> 'customers' AS customers, data -> 'orders' AS orders, data -> 'products' AS products,
      data -> 'species' AS species, data -> 'shipments' AS shipments FROM app_state WHERE id = $1 FOR SHARE`, [stateId]);
    const state = rows[0] ?? {};
    refreshLockedMutationAuth(req, state, { code: "MEMBERSHIP_ACCOUNT_CHANGED" });
    requireMembershipLinkPermission(req);
    const detail = buildMembershipCustomerDetail(state, {
      customerId: url.searchParams.get("customerId"), targetOrderId: url.searchParams.get("targetOrderId"),
      visibleSiteIds: visibleSiteIdsForAccount(req.auth.account, state),
    }, orderSettlementFees);
    if (detail.kind === "customer" && miniProgramAppId) {
      const [member] = await miniMemberships.activeMembers(client, detail.customer.id);
      if (member) detail.customer.memberNo = member.memberNo;
    }
    await client.query("COMMIT");
    sendJson(req, res, 200, detail, headers);
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => undefined);
    const statusCode = Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 500 ? Number(error.statusCode) : 503;
    sendJson(req, res, statusCode, { ok: false, error: statusCode >= 500 ? "客户资料暂时无法加载，请稍后重试" : clientErrorText(error),
      ...(error?.code ? { code: error.code } : {}) }, headers);
  } finally { client?.release(); }
  return true;
}

const membershipUuidSource = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const membershipRelinkSubmitPath = new RegExp(`^/api/customers/mini-memberships/(${membershipUuidSource})/relink-requests$`, "i");
const membershipRelinkReviewPath = new RegExp(`^/api/customers/mini-memberships/relink-requests/(${membershipUuidSource})/review$`, "i");

async function handleMiniMembershipManagement(req, res, url) {
  const listing = url.pathname === "/api/customers/mini-memberships" && req.method === "GET";
  const review = req.method === "POST" && /^\/api\/customers\/mini-memberships\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/review$/.exec(url.pathname);
  const activeMembers = req.method === "GET" && url.pathname === "/api/customers/mini-memberships/active";
  const relinkRequests = req.method === "GET" && url.pathname === "/api/customers/mini-memberships/relink-requests";
  const relinkSubmit = req.method === "POST" && membershipRelinkSubmitPath.exec(url.pathname);
  const relinkReview = req.method === "POST" && membershipRelinkReviewPath.exec(url.pathname);
  const orderPoints = ["GET", "POST"].includes(req.method) && /^\/api\/orders\/([^/]+)\/customer-points$/.exec(url.pathname);
  const pointMembers = req.method === "GET" && url.pathname === "/api/customers/mini-points";
  const pointMember = ["GET", "POST"].includes(req.method) && /^\/api\/customers\/mini-points\/([^/]+)$/.exec(url.pathname);
  const pointRequests = req.method === "GET" && url.pathname === "/api/customers/mini-point-requests";
  const pointRequestReview = req.method === "POST" && /^\/api\/customers\/mini-point-requests\/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})\/review$/.exec(url.pathname);
  if (!listing && !review && !activeMembers && !relinkRequests && !relinkSubmit && !relinkReview
    && !orderPoints && !pointMembers && !pointMember && !pointRequests && !pointRequestReview) return false;
  const requireMembershipAdmin = () => {
    if (req.auth?.account?.accessRole !== "admin") throw new MembershipError(403, "仅管理员可以处理会员与积分审核");
  };
  const reply = (status, body) => sendJson(req, res, status, body, { "Cache-Control": "no-store, private" });
  let client;
  try {
    const authorize = () => {
      if (orderPoints) requireModulePermissionForAuth(req, "orders", "update");
      else if (pointMembers || pointMember) requireModulePermissionForAuth(req, "customers", "update");
      else if (listing || review || activeMembers || relinkSubmit) requireMembershipLinkPermission(req);
      else requireMembershipAdmin();
    };
    authorize();
    if (orderPoints && req.method === "POST") throw new MembershipError(410, "订单积分已改为自动计算，额外赠送请使用积分管理");
    const body = req.method === "POST" ? await readMembershipBody(req, readBody, relinkSubmit || relinkReview ? 4096 : 2048) : {};
    if (review && (!["link", "create", "reject"].includes(body.action)
        || (body.action === "link" && (typeof body.customerId !== "string" || !body.customerId)))) {
      throw new MembershipError(400, "请选择会员审核操作及客户档案");
    }
    if (review && body.action !== "link") requireMembershipAdmin();
    const relinkSubmission = relinkSubmit ? normalizeMembershipRelinkRequest({ ...body, miniCustomerId: relinkSubmit[1] }) : null;
    const relinkDecision = relinkReview ? normalizeMembershipRelinkReview(body) : null;
    const gift = pointMember && req.method === "POST" ? normalizeGiftPoints(body) : null;
    const pointDecision = pointRequestReview ? normalizePointRequestReview(body) : null;
    await miniMemberships.ensureSchema(miniProgramAuth.ensureSchema);
    client = await pool.connect();
    await client.query("BEGIN");
    const useCustomerProjection = listing || activeMembers || relinkRequests || relinkSubmit || relinkReview || pointMembers || pointMember || pointRequests || pointRequestReview;
    const lock = gift || pointRequestReview || relinkSubmit || relinkReview ? "FOR UPDATE" : "FOR SHARE";
    let state;
    if (orderPoints) {
      state = await readOrderPanel(client, stateId, { forShare: true });
    } else {
      const { rows } = await client.query(useCustomerProjection
        ? `SELECT data->'customers' AS customers, data->'personnel' AS personnel FROM app_state WHERE id = $1 ${lock}`
        : "SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      state = (useCustomerProjection ? rows[0] : rows[0]?.data) ?? {};
    }
    refreshLockedMutationAuth(req, state);
    authorize();
    const actor = authenticatedOperator(req);
    const customers = Array.isArray(state.customers) ? state.customers : [];
    let result;
    if (listing) {
      const params = url.searchParams;
      if (params.getAll("reference").length > 1 || params.getAll("detail").length > 1 ||
          (params.has("detail") && params.get("detail") !== "1")) {
        throw new MembershipError(400, "请选择一份会员申请");
      }
      result = { applications: await miniMemberships.listApplications(params.get("reference"), client, {
        customers, detail: params.get("detail") === "1",
      }) };
    } else if (activeMembers) {
      result = { members: await miniMemberships.relinks.listActive(client, { customers, query: url.searchParams.get("query") ?? "" }) };
    } else if (relinkRequests) {
      result = { requests: await miniMemberships.relinks.list(client) };
    } else if (relinkSubmit) {
      result = await miniMemberships.relinks.submit(client, {
        ...relinkSubmission, customers,
        requestedBy: authenticatedOperatorName(req), requestedById: String(req.auth.account.id),
      });
    } else if (relinkReview) {
      result = await miniMemberships.relinks.review(client, {
        ...relinkDecision, mutationId: relinkReview[1].toLowerCase(), customers,
        reviewedBy: authenticatedOperatorName(req), reviewedById: String(req.auth.account.id),
      });
    } else if (review) {
      if (body.action !== "link") requireMembershipAdmin();
      const customer = await miniMemberships.review(client, {
        id: review[1], reference: body.reference, action: body.action, customerId: body.customerId, customers,
        createCustomer: (fields) => normalizeCustomerInput({ ...fields, source: "微信" }), reviewer: actor,
      });
      if (body.action === "create") {
        await bindCreatedCustomers(client, stateId, state, [customer], req.auth.account);
        const customerSources = Array.isArray(state.customerSources) ? state.customerSources : [];
        const operationLog = createOperationLog(req, "客户管理", "添加记录", `从会员申请新增客户「${customer.name}」`);
        await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [stateId, JSON.stringify({
          ...state, customers: [...customers, customer], customerSources: [...new Set([...customerSources, "微信"])],
          operationLogs: pushOperationLog(state.operationLogs, operationLog),
        })]);
      }
      result = req.auth.account.accessRole === "admin" ? { customer } : {};
    } else if (pointRequests || pointRequestReview) {
      result = pointRequests ? { requests: await miniMemberships.pointRequests.list(client) }
        : await miniMemberships.pointRequests.review(client, {
          mutationId: pointRequestReview[1].toLowerCase(), ...pointDecision,
          reviewedBy: authenticatedOperatorName(req), reviewedById: String(req.auth.account.id),
          customers,
        });
    } else if (pointMembers || pointMember) {
      let customerId = null;
      try { if (pointMember) customerId = decodeURIComponent(pointMember[1]); }
      catch (_) { throw new MembershipError(400, "客户档案编号无效"); }
      result = await manageMiniPoints(client, req, state, customerId, url.searchParams.get("query") ?? "", gift);
    } else {
      let orderId;
      try { orderId = decodeURIComponent(orderPoints[1]); }
      catch (_) { throw new MembershipError(400, "订单编号无效"); }
      const { order } = resolveAuthorizedLockedOrderTarget(req, state, orderId);
      assertOrderBusinessMutationOwner(state, order, req.auth.account);
      const legacy = await miniMemberships.findOrderAward(client, orderId);
      const shipments = (state.shipments ?? []).filter((shipment) => String(shipment.orderId) === orderId);
      const credit = membershipOrderCredit(order, shipments, legacy, calculateOrderPoints);
      result = { eligible: !credit.reason, ...credit };
    }
    if ((gift || pointRequestReview) && result.request && !result.idempotent) {
      await recordCustomerApproval(client, stateId, state.personnel, POINT_NOTICE, result.request.id);
    }
    await client.query("COMMIT");
    reply(200, { ok: true, ...result });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    const expected = Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500;
    reply(expected ? error.statusCode : 503, { ok: false, error: expected ? clientErrorText(error) : "会员或积分服务暂时不可用，请稍后重试",
      ...(expected && error.code ? { code: error.code } : {}) });
  } finally { client?.release(); }
  return true;
}

async function handleApi(req, res, url) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, jsonHeaders);
    res.end();
    return;
  }

  if (await pointsShop.handle(req, res, url, false)) return;
  const miniResponse = await miniProgramAuth.handle(req, url);
  if (miniResponse) {
    sendJson(req, res, miniResponse.status, miniResponse.body, miniResponse.headers);
    return;
  }

  if (url.pathname === "/api/assistant/feishu/events" && req.method === "POST") {
    try {
      const rawBody = await readBody(req);
      const payload = JSON.parse(rawBody || "{}");
      if (!verifyFeishuEventToken(payload)) {
        sendJson(req, res, 403, { ok: false, error: "Invalid Feishu verification token" });
        return;
      }

      const challenge = feishuChallenge(payload);
      if (challenge) {
        sendJson(req, res, 200, { challenge });
        return;
      }

      if (payload.encrypt) {
        sendJson(req, res, 400, {
          ok: false,
          error: "Encrypted Feishu callbacks are not supported. Disable callback encryption or add decryption support.",
        });
        return;
      }

      const event = extractFeishuTextEvent(payload);
      if (!event.text) {
        sendJson(req, res, 200, { ok: true, ignored: true, reason: event.ignoredReason || "No text message" });
        return;
      }

      await ensureSchema();
      const { rows } = await pool.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
      const result = await answerAssistantQuestion({
        message: event.text,
        state: rows[0]?.data ?? {},
        siteId: feishuConfig.defaultSiteId,
        source: "feishu",
      });

      let replied = false;
      let replyError = null;
      if (event.messageId && feishuAppReady()) {
        try {
          await replyFeishuMessage(event.messageId, result.answer);
          replied = true;
        } catch (error) {
          replyError = clientErrorText(error) || "Failed to reply Feishu message";
        }
      } else if (!feishuAppReady()) {
        replyError = "FEISHU_APP_ID and FEISHU_APP_SECRET are not configured";
      }

      sendJson(req, res, 200, {
        ok: true,
        replied,
        replyError,
        aiConfigured: result.aiConfigured,
      });
    } catch (error) {
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "Failed to handle Feishu event" });
    }
    return;
  }

  if (url.pathname === "/api/auth/logout" && req.method === "POST") {
    sendJson(req, res, 200, { ok: true }, { "Set-Cookie": clearAuthCookieHeader() });
    return;
  }

  if (url.pathname === "/api/schedule" || url.pathname === "/api/orders/my-tasks" || url.pathname === "/api/dashboard-summary" || url.pathname === "/api/dashboard-focus" || url.pathname === "/api/stock/loss-price" ||
      url.pathname === "/api/shipments/fulfillment-correction" ||
      url.pathname === "/api/batches/detail" || url.pathname === "/api/batches/fish-history" || url.pathname === "/api/batches/order-detail" ||
      url.pathname === "/api/orders/new-customer/linked-detail" || url.pathname === "/api/public-catalog/stock-options" ||
      url.pathname === "/api/stock/status-history" || url.pathname === "/api/orders/wholesale-tag" || url.pathname.startsWith("/api/orders/owner-assignment") || url.pathname.startsWith("/api/orders/new-customer/evidence")) {
    res.setHeader("Cache-Control", "no-store, private");
  }

  if (!isPublicApiRoute(req, url) && !bearerTokenFromRequest(req)) {
    sendJson(req, res, 401, { ok: false, error: "Authentication required" });
    return;
  }

  if (url.pathname === "/api/version" && req.method === "GET") {
    sendJson(req, res, 200, {
      product: "fishroom-management-system",
      revision: releaseRevision,
      buildTime: releaseBuiltAt || null,
    }, { "Cache-Control": "no-store" });
    return;
  }

  await ensureSchema();

  if (url.pathname === "/api/health" && req.method === "GET") {
    const { rows } = await pool.query("SELECT current_database() AS database, current_user AS user");
    sendJson(req, res, 200, {
      status: "ok",
      storage: "postgresql",
      database: rows[0]?.database,
      user: rows[0]?.user,
      host: pgConfig.host,
      port: pgConfig.port,
      table: "app_state",
      cos: {
        enabled: cosReady(),
        bucket: cosConfig.bucket || null,
        region: cosConfig.region || null,
        publicBaseUrl: cosReady() ? cosBaseUrl() : null,
      },
      assistant: assistantPublicConfig(),
    });
    return;
  }

  if (url.pathname === "/api/auth/login" && req.method === "POST") {
    let release;
    try {
      const body = JSON.parse(await readBody(req, 64 * 1024) || "{}");
      const username = String(body.username ?? "").trim();
      const password = String(body.password ?? "");
      if (!username || !password) {
        sendJson(req, res, 400, { ok: false, error: "用户名和密码不能为空" });
        return;
      }
      release = await loginLimiter.acquire();
      if (res.destroyed) return;
      const matching = async () => (await readAuthAccounts()).filter(person => String(person?.username ?? "") === username);
      const candidates = await matching();
      const verified = candidates.length === 1 && await verifyPassword(candidates[0].password, password);
      if (candidates.length !== 1 || passwordNeedsRehash(candidates[0]?.password)) {
        await scryptAsync(password, randomBytes(16), 32);
      }
      // The async password check must not revive a disabled or reset login.
      const latest = verified ? await matching() : [];
      const account = latest.length === 1 && constantTimeStringEqual(latest[0].password, candidates[0].password) &&
        sessionVersionForAccount(latest[0]) === sessionVersionForAccount(candidates[0]) ? latest[0] : null;
      const user = account ? publicUserFromAccount(account) : null;
	      if (!user || (process.env.NODE_ENV === "production" && !allowDefaultCredentials && isDefaultCredential(username, password))) {
	        sendJson(req, res, 401, { ok: false, error: "用户名或密码错误" });
	        return;
	      }
	      if (passwordNeedsRehash(account.password)) {
	        await rehashStoredPasswordIfNeeded(username, password);
	      }
      const session = createAuthToken(user, account);
      sendJson(req, res, 200, {
        ok: true,
        user,
        token: session.token,
        expiresAt: session.expiresAt,
      }, { "Set-Cookie": authCookieHeader(session.token, session.expiresAt) });
    } catch (error) {
      if (error instanceof SyntaxError) sendJson(req, res, 400, { ok: false, error: "登录请求格式错误" });
      else {
        console.warn("[login]", diagnosticCode(error));
        sendJson(req, res, 503, { ok: false, error: "登录服务繁忙，请稍后重试" });
      }
    } finally { release?.(); }
    return;
  }

  if (!isPublicApiRoute(req, url) && !req.auth) {
    const auth = await authenticateApiRequest(req);
    if (!auth) {
      sendJson(req, res, 401, { ok: false, error: "Authentication required" });
      return;
    }
    req.auth = auth;
  }

  // Deny by default before dispatching any management module, including
  // general state slices, exports, attachments and future mutation handlers.
  if (isInventoryOnly(req.auth?.account) && !isPublicApiRoute(req, url)) {
    if (req.method === "GET" && url.pathname === "/api/inventory/readonly") {
      const fields = ["personnel", "sites", "tankGroups", "stock", "products", "species", "orders", "shipments"];
      const { rows } = await pool.query(`SELECT fields.* ${stateProjection(fields)}`, [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]);
      const account = refreshLockedMutationAuth(req, state);
      const sites = getSitesFromState(state);
      const visible = normalizeVisibleSiteIds(account.inventoryOnlySiteIds, sites);
      if (!isInventoryOnly(account) || !visible.length) {
        sendJson(req, res, 403, { error: "当前账号无可见库存" });
        return;
      }
      sendJson(req, res, 200, {
        personnelId: account.id,
        inventory: inventoryOnlyView(state, sites, visible, shippedOutStockIds(state)),
      });
      return;
    }
    if (req.method !== "GET" || url.pathname !== "/api/auth/me") {
      sendJson(req, res, 403, { error: "当前账号仅可查看库存明细" });
      return;
    }
  }

  if (url.pathname.startsWith("/api/dsh-trial/")) return handleTrial(req, res, url);
  if (await handleSchedule(req, res, url)) return;
  if (await handleStoredValue(req, res, url)) return;
  if (await pointsShop.handle(req, res, url, true)) return;
  if (url.pathname === "/api/fish-gallery") return handleFishGallery(req, res, url);
  if (url.pathname === "/api/fish-analysis/trial") return triageTrial.handle(req, res, url);
  if (await fishAnalysis.handleAdmin(req, res, url)) return;
  if (await handleCustomerService(req, res, url)) return;
  if (await handleMembershipCustomerDetail(req, res, url)) return;
  if (await handleMiniMembershipManagement(req, res, url)) return;

  if (url.pathname === "/api/weather/forecast" && req.method === "GET") {
    try {
      const address = String(url.searchParams.get("address") ?? "").trim();
      const forecast = await weatherForecastForAddress(address);
      sendJson(req, res, 200, { ok: true, ...forecast });
    } catch (error) {
      sendJson(req, res, 502, { ok: false, error: "天气预报获取失败" });
    }
    return;
  }

  if (url.pathname === "/api/public/media/cos" && ["GET", "HEAD"].includes(req.method)) {
    try {
      const mediaUrl = String(url.searchParams.get("url") ?? "").trim();
      const key = cosKeyFromUrl(mediaUrl);
      if (!key) {
        sendJson(req, res, 400, { error: "Invalid COS media URL" });
        return;
      }
      const now = Date.now();
      const expiresAt = url.searchParams.get("expires");
      const validToken = verifyPublicMediaUrlToken({
        mediaUrl,
        expiresAt,
        signature: url.searchParams.get("signature"),
        secret: authTokenSecret,
        now,
      });
      if (!validToken) {
        sendJson(req, res, 403, { error: "Public media link is invalid or expired" });
        return;
      }
      const maxAge = publicMediaCacheMaxAgeSeconds(expiresAt, { now });
      if (url.searchParams.get("preview") === "card" &&
          await servePublicPhotoPreview(req, res, key, `public, max-age=${maxAge}`)) return;
      await streamPublicCosObject(req, res, key, `public, max-age=${maxAge}`);
    } catch (error) {
      sendJson(req, res, 500, { ok: false, error: "Failed to load public media" });
    }
    return;
  }

  if (url.pathname === "/api/public/media/video-derivative" && ["GET", "HEAD"].includes(req.method)) {
    try {
      const source = String(url.searchParams.get("url") ?? "").trim();
      const kind = normalizeVideoDerivativeKind(url.searchParams.get("kind"));
      const now = Date.now();
      const expiresAt = url.searchParams.get("expires");
      const validToken = verifyPublicVideoDerivativeToken({
        source,
        kind,
        expiresAt,
        signature: url.searchParams.get("signature"),
        secret: authTokenSecret,
        now,
      });
      if (!validToken) {
        sendJson(req, res, 403, { error: "Public video preview link is invalid or expired" }, {
          "Cache-Control": "no-store",
        });
        return;
      }
      if (!videoDerivativeSourceDescriptor(source)) {
        sendJson(req, res, 400, { error: "Invalid video preview source" }, {
          "Cache-Control": "no-store",
        });
        return;
      }

      const paths = kind === VIDEO_DERIVATIVE_KINDS.playback
        ? await ensureVideoPlayback(source)
        : await ensureVideoDerivatives(source);
      if (req.aborted || res.destroyed) return;
      const filePath = kind === VIDEO_DERIVATIVE_KINDS.poster
        ? paths.posterPath
        : kind === VIDEO_DERIVATIVE_KINDS.playback
          ? paths.playbackPath
        : paths.previewPath;
      const maxAge = publicMediaCacheMaxAgeSeconds(expiresAt);
      await sendVideoDerivativeFile(req, res, filePath, kind, `public, max-age=${maxAge}`);
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const candidateStatus = Number(error?.statusCode ?? 0);
      const status = [400, 404, 413, 415, 503].includes(candidateStatus) ? candidateStatus : 502;
      sendJson(req, res, status, {
        error: status === 503
          ? "视频预览生成任务较多，请稍后重试"
          : status === 404
            ? "视频预览源文件不存在"
            : status === 413
              ? "视频源文件超过处理上限"
              : status === 415
                ? "视频源文件类型无效"
                : "视频预览生成失败，请稍后重试",
      }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (url.pathname === "/api/public-catalog/stock-options" && req.method === "POST") {
    try {
      if (req.auth?.account?.accessRole !== "admin") throw httpError(403, "仅管理员可以管理鱼单展示");
      const input = parsePublicCatalogStockOptionsInput(JSON.parse(await readBody(req, 2 * 1024 * 1024)));
      const { rows } = await pool.query(
        `SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
                data -> 'stock' AS stock, data -> 'products' AS products, data -> 'species' AS species,
                data -> 'tankGroups' AS tank_groups, data -> 'orders' AS orders,
                data -> 'shipments' AS shipments, data -> 'publicCatalogPolicy' AS public_catalog_policy
         FROM app_state WHERE id = $1`, [stateId]
      );
      const row = rows[0];
      if (!row) throw httpError(404, "系统状态不存在");
      const state = normalizePickupShipmentsForState({ ...publicCatalogProjectionFromRow(row), personnel: row.personnel });
      refreshLockedMutationAuth(req, state, { code: "PUBLIC_CATALOG_ACCOUNT_CHANGED" });
      if (req.auth?.account?.accessRole !== "admin") throw httpError(403, "仅管理员可以管理鱼单展示");
      const sites = getSitesFromState(state).map(({ id, name }) => ({ id, name }));
      if (input.siteId !== ALL_SITE_ID && !sites.some((site) => site.id === input.siteId)) {
        throw httpError(400, "场地不存在，请刷新后重试");
      }
      const hiddenIds = new Set(input.hiddenStockIds ?? normalizePublicCatalogPolicy(state.publicCatalogPolicy).hiddenStockIds);
      const uniqueIds = uniqueNonEmptyEntityIds(state.stock);
      const shippedIds = shippedOutStockIds(state);
      const reservedIds = orderActiveStockIds(state);
      const products = new Map(state.products.map((item) => [String(item?.id ?? ""), item]));
      const species = new Map(state.species.map((item) => [String(item?.id ?? ""), item]));
      const siteNames = new Map(sites.map((site) => [site.id, site.name]));
      const tanksById = new Map();
      for (const group of state.tankGroups) {
        for (const subTank of Array.isArray(group?.subTanks) ? group.subTanks : []) {
          const id = String(subTank?.id ?? "").trim();
          if (id && !tanksById.has(id)) tanksById.set(id, { group, subTank });
        }
      }
      const specialTankIds = new Set(["__in_transit__", "__unassigned__"]);
      if (input.subTankId !== "all" && !specialTankIds.has(input.subTankId) && !tanksById.has(input.subTankId)) {
        throw httpError(400, "缸位不存在，请刷新后重试");
      }
      const needle = input.search.toLocaleLowerCase();
      const matches = [];
      for (const item of state.stock) {
        const id = String(item?.id ?? "").trim();
        if (!uniqueIds.has(id)) continue;
        const hidden = hiddenIds.has(id);
        const outStock = shippedIds.has(id);
        if ((item.lost || outStock) && !hidden) continue;
        if (input.filter === "hidden" && !hidden) continue;
        const tank = tanksById.get(String(item.subTankId ?? "").trim());
        const inTransit = isStockInTransfer(item);
        const siteId = normalizeSiteId(inTransit
          ? item.tankTransfer?.fromSiteId || tank?.group?.siteId || item.siteId
          : tank?.group?.siteId || item.siteId);
        if (input.siteId !== ALL_SITE_ID && input.siteId !== siteId) continue;
        const product = products.get(String(item.productId ?? ""));
        const tankGroupId = inTransit ? "__in_transit__" : tank ? String(tank.group.id) : "__unassigned__";
        const tankGroupName = inTransit ? "移缸在途" : tank ? String(tank.group.name ?? "") : "未分配/原缸位已删除";
        const subTankId = inTransit ? "__in_transit__" : tank ? String(tank.subTank.id) : "__unassigned__";
        const subTankName = inTransit ? "移缸在途" : tank ? String(tank.subTank.name ?? "") : "未分配/原缸位已删除";
        const candidate = {
          id, code: String(item.code ?? ""), productId: String(item.productId ?? ""),
          productName: String(product?.name ?? "未知商品"),
          speciesName: String(species.get(String(product?.speciesId ?? ""))?.name ?? ""),
          productSize: String(product?.size ?? ""), productOrigin: String(product?.origin ?? ""),
          siteId, siteName: siteNames.get(siteId) || siteId,
          tankGroupId, tankGroupName, subTankId, subTankName,
          tankName: inTransit ? `移缸在途${item.tankTransfer?.fromTankName ? `（原缸：${String(item.tankTransfer.fromTankName)}）` : ""}`
            : tank ? [tankGroupName, subTankName].filter(Boolean).join(" / ") : tankGroupName,
          status: String(item.status ?? "healthy"), sold: Boolean(item.sold || reservedIds.has(id)),
          inTransit, lost: Boolean(item.lost), outStock, hidden,
        };
        if (needle && ![candidate.id, candidate.code, candidate.productName, candidate.speciesName,
          candidate.productSize, candidate.productOrigin, candidate.siteName, candidate.tankName]
          .some((value) => value.toLocaleLowerCase().includes(needle))) continue;
        matches.push(candidate);
      }
      const sortFields = ["siteId", "tankGroupId", "subTankId", "productId", "code", "id"];
      matches.sort((left, right) => {
        for (const field of sortFields) {
          const compared = left[field].localeCompare(right[field], "zh-CN", { numeric: true });
          if (compared) return compared;
        }
        return 0;
      });
      const tankCounts = new Map();
      for (const item of matches) {
        const key = JSON.stringify([item.siteId, item.tankGroupId, item.subTankId]);
        if (!tankCounts.has(key)) {
          const { siteId, siteName, tankGroupId, tankGroupName, subTankId, subTankName } = item;
          tankCounts.set(key, { siteId, siteName, tankGroupId, tankGroupName, subTankId, subTankName, count: 0 });
        }
        tankCounts.get(key).count += 1;
      }
      const filteredMatches = input.subTankId === "all" ? matches : matches.filter((item) => item.subTankId === input.subTankId);
      const page = Math.min(input.page, Math.max(1, Math.ceil(filteredMatches.length / input.pageSize)));
      const pageItems = filteredMatches.slice((page - 1) * input.pageSize, page * input.pageSize);
      const previewsById = new Map();
      if (pageItems.length > 0) {
        // Bound both the database projection and response to this page only.
        // Photos take precedence (as in daily maintenance); video-only fish get
        // a generated still poster, never the original video or autoplay media.
        const previewResult = await pool.query(
          `WITH picker_records AS MATERIALIZED (
             SELECT record_item, record_position
             ${detachedHistory ? `FROM (SELECT state_id AS id,record AS record_item,position AS record_position
                      FROM app_bio_records WHERE state_id=$1) AS records
             WHERE id=$1 AND record_item ->> 'stockItemId' = ANY($2::text[])` : `FROM app_state,
                  jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb))
                    WITH ORDINALITY AS records(record_item, record_position)
             WHERE id = $1 AND record_item ->> 'stockItemId' = ANY($2::text[])`}
           ), picker_media AS (
             SELECT record_item ->> 'stockItemId' AS stock_item_id,
                    record_item ->> 'date' AS recorded_at, record_position,
                    kind, media_url, media_position
             FROM picker_records
             CROSS JOIN (VALUES ('photos'), ('videos')) AS kinds(kind)
             CROSS JOIN LATERAL jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(record_item -> kind) = 'array'
                 THEN record_item -> kind ELSE '[]'::jsonb END
             ) WITH ORDINALITY AS media(media_url, media_position)
             WHERE length(media_url) BETWEEN 1 AND 4096
               AND media_url ~ '^(/uploads/|https?://)'
               AND media_url !~* '(personnel-private|new-customer-evidence|/api/|\\.\\.|%2e|%2f|%5c|video-derived)'
               AND ((kind = 'photos' AND media_url ~* '\\.(jpe?g|png|webp|gif|heic|heif)([?#].*)?$')
                 OR (kind = 'videos' AND media_url ~* '\\.(mp4|mov|m4v|webm|3gp|3g2)([?#].*)?$'))
           ), picker_ranked AS (
             SELECT *, row_number() OVER (
               PARTITION BY stock_item_id, kind
               ORDER BY recorded_at DESC NULLS LAST, record_position DESC, media_position DESC
             ) AS preview_rank FROM picker_media
           )
           SELECT stock_item_id, kind, media_url AS picker_preview_url
           FROM picker_ranked WHERE preview_rank = 1`,
          [stateId, pageItems.map((item) => item.id)]
        );
        for (const preview of previewResult.rows) {
          const entry = previewsById.get(preview.stock_item_id) ?? {};
          if (preview.kind === "photos") entry.photo = catalogStockPickerImageUrl(preview.picker_preview_url);
          if (preview.kind === "videos") entry.poster = publicVideoDerivativeUrl(preview.picker_preview_url, VIDEO_DERIVATIVE_KINDS.poster);
          previewsById.set(preview.stock_item_id, entry);
        }
      }
      const items = pageItems.map((item) => {
        const preview = previewsById.get(item.id);
        return { ...item, imageUrl: preview?.photo || preview?.poster || catalogStockPickerImageUrl(products.get(item.productId)?.imageUrl) };
      });
      sendJson(req, res, 200, { ok: true, items, total: filteredMatches.length, page, pageSize: input.pageSize,
        sites, tanks: [...tankCounts.values()] });
    } catch (error) {
      sendJson(req, res, error?.statusCode || 400, { ok: false, error: clientErrorText(error) || "鱼只列表加载失败" });
    }
    return;
  }

  if (url.pathname === "/api/public/catalog" && req.method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    let releaseProjectionSlot = null;
    try {
      const requestedSiteId = normalizeSiteScope(url.searchParams.get("siteId") ?? ALL_SITE_ID);
      const versionResult = await pool.query(
        "SELECT revision::text AS version FROM app_state WHERE id = $1",
        [stateId]
      );
      const observedRevision = String(versionResult.rows[0]?.version ?? "");
      const cacheKey = requestedSiteId;
      const cached = await readPublicProjection(publicCatalogCache, cacheKey, observedRevision, res);
      if (cached.hit) {
        sendCatalog(req, res, cached.value);
        return;
      }
      if (detachedHistory) {
        const { catalog } = await detachedCatalogForSite(requestedSiteId, observedRevision);
        sendCatalog(req, res, catalog);
        return;
      }

      releaseProjectionSlot = await publicProjectionLimiter.acquire();
      const cachedAfterWait = cachedPublicProjection(publicCatalogCache, cacheKey, observedRevision);
      if (cachedAfterWait.hit) {
        sendCatalog(req, res, cachedAfterWait.value);
        return;
      }

      // Unpack the large JSONB value once. OFFSET 0 keeps the single-row
      // subquery from being inlined for each field, without a full temp copy.
      const { rows } = await pool.query(
        `WITH source AS NOT MATERIALIZED (
           SELECT data || '{}'::jsonb AS data, revision::text AS version
           FROM app_state
           WHERE id = $1 OFFSET 0
         )
         SELECT
           version,
           data -> 'sites' AS sites,
           data -> 'species' AS species,
           data -> 'speciesCategories' AS species_categories,
           data -> 'speciesCategoryMajorMap' AS species_category_major_map,
           data -> 'publicCatalogPolicy' AS public_catalog_policy,
           data -> 'products' AS products,
           data -> 'tankGroups' AS tank_groups,
           data -> 'stock' AS stock,
           data -> 'orders' AS orders,
           data -> 'shipments' AS shipments,
           ${PUBLIC_BATCH_ARRIVALS_SQL} AS public_batch_arrivals,
           ${PUBLIC_SPECIMEN_HISTORY_SQL} AS specimen_history_digests,
           COALESCE((
             ${detachedHistory ? `SELECT jsonb_agg(record_item ORDER BY position)
             FROM (SELECT record AS record_item,position FROM app_bio_records WHERE state_id=$1) AS bio_rows` : `SELECT jsonb_agg(record_item)
             FROM jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb)) AS records(record_item)`}
             WHERE record_item -> 'publicHidden' IS DISTINCT FROM 'true'::jsonb
               AND (
               CASE WHEN jsonb_typeof(record_item -> 'photos') = 'array'
                 THEN jsonb_array_length(record_item -> 'photos') ELSE 0 END > 0
               OR
               CASE WHEN jsonb_typeof(record_item -> 'videos') = 'array'
                 THEN jsonb_array_length(record_item -> 'videos') ELSE 0 END > 0
               )
           ), '[]'::jsonb) AS bio_records
         FROM source`,
        [stateId]
      );
      const row = rows[0] ?? {};
      const catalog = buildPublicCatalog(
        publicCatalogProjectionFromRow(row),
        requestedSiteId
      );
      storePublicProjection(
        publicCatalogCache,
        cacheKey,
        row.version,
        catalog,
        Math.max(8, getSitesFromState(publicCatalogProjectionFromRow(row)).length * 2)
      );
      sendCatalog(req, res, catalog);
    } catch (error) {
      sendJson(req, res, Number(error?.statusCode ?? 500), {
        ok: false,
        error: "公开鱼单暂时无法加载，请稍后重试",
      });
    } finally {
      releaseProjectionSlot?.();
    }
    return;
  }

  if (url.pathname === "/api/public/bio-records" && req.method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    let releaseProjectionSlot = null;
    try {
      const stockItemId = String(url.searchParams.get("stockItemId") ?? "").trim();
      if (!stockItemId) {
        sendJson(req, res, 400, { ok: false, error: "stockItemId is required" });
        return;
      }
      const requestedSiteId = normalizeSiteScope(url.searchParams.get("siteId") ?? ALL_SITE_ID);
      const versionResult = await pool.query(
        "SELECT revision::text AS version FROM app_state WHERE id = $1",
        [stateId]
      );
      const observedRevision = String(versionResult.rows[0]?.version ?? "");
      const cacheKey = JSON.stringify([requestedSiteId, stockItemId]);
      const replyTimeline = records => records
        ? sendJson(req, res, 200, { ok: true, bioRecords: records })
        : sendJson(req, res, 404, { ok: false, error: "Stock item is not public" });
      const cached = await readPublicProjection(publicBioRecordsCache, cacheKey, observedRevision, res);
      if (cached.hit) {
        replyTimeline(cached.value);
        return;
      }
      if (detachedHistory) {
        const records = await detachedPublicTimeline(requestedSiteId, stockItemId, observedRevision, cacheKey);
        if (records !== undefined) { replyTimeline(records); return; }
      }

      releaseProjectionSlot = await publicProjectionLimiter.acquire();
      const cachedAfterWait = cachedPublicProjection(publicBioRecordsCache, cacheKey, observedRevision);
      if (cachedAfterWait.hit) {
        replyTimeline(cachedAfterWait.value);
        return;
      }

      // The matching catalog has already enforced visibility, order status,
      // display caps and site. Pin the read to that exact state revision.
      // A concurrent edit or a cold catalog requires the full selection below.
      const catalog = await readPublicProjection(publicCatalogCache, requestedSiteId, observedRevision);
      if (catalog.hit && observedRevision) {
        if (!catalog.value.stock.some(item => item.id === stockItemId)) {
          replyTimeline(null);
          return;
        }
        const { rows: [snapshot] } = await pool.query(
          `SELECT revision::text AS version, COALESCE((
             ${detachedHistory ? `SELECT jsonb_agg(item ORDER BY position)
             FROM (SELECT record AS item,position FROM app_bio_records WHERE state_id=$1) AS records` : `SELECT jsonb_agg(item)
             FROM jsonb_array_elements(jsonb_path_query_array(
               data, '$.bioRecords[*] ? (@.stockItemId == $target)', jsonb_build_object('target', $2::text)
             )) AS records(item)`}
             WHERE item ->> 'stockItemId' = $2 AND item -> 'publicHidden' IS DISTINCT FROM 'true'::jsonb
           ), '[]'::jsonb) AS visible_timeline
           FROM app_state WHERE id = $1 AND revision::text = $3`,
          [stateId, stockItemId, observedRevision]
        );
        if (snapshot?.version === observedRevision && Array.isArray(snapshot.visible_timeline)) {
          const records = publicBioRecordTimeline(snapshot.visible_timeline, stockItemId);
          storePublicProjection(publicBioRecordsCache, cacheKey, observedRevision, records, PUBLIC_BIO_CACHE_MAX_ENTRIES);
          replyTimeline(records);
          return;
        }
      }

      const { rows } = await pool.query(
        `WITH source AS MATERIALIZED (
           SELECT data, revision::text AS version
           FROM app_state
           WHERE id = $1
         ),
         target_stock AS MATERIALIZED (
           SELECT stock_item
           FROM source,
             LATERAL jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS stock_rows(stock_item)
           WHERE stock_item ->> 'id' = $2
         ),
         candidate_stock AS MATERIALIZED (
           SELECT candidate_item AS stock_item, candidate_ordinality AS inventory_ordinality
           FROM source,
             LATERAL jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb))
               WITH ORDINALITY AS stock_rows(candidate_item, candidate_ordinality)
           WHERE candidate_item ->> 'productId' = (
             SELECT stock_item ->> 'productId' FROM target_stock LIMIT 1
           )
         ),
         candidate_stock_ids AS MATERIALIZED (
           SELECT stock_item ->> 'id' AS stock_item_id
           FROM candidate_stock
           WHERE COALESCE(stock_item ->> 'id', '') <> ''
         ),
         relevant_orders AS MATERIALIZED (
           SELECT order_item
           FROM source,
             LATERAL jsonb_array_elements(COALESCE(data -> 'orders', '[]'::jsonb)) AS order_rows(order_item)
           WHERE EXISTS (
             SELECT 1
             FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(order_item -> 'items') = 'array'
                 THEN order_item -> 'items' ELSE '[]'::jsonb END
             ) AS order_items(item)
             WHERE item ->> 'stockItemId' IN (
               SELECT stock_item_id FROM candidate_stock_ids
             )
           )
         )
         SELECT
           version,
           data -> 'sites' AS sites,
           data -> 'speciesCategoryMajorMap' AS species_category_major_map,
           data -> 'publicCatalogPolicy' AS public_catalog_policy,
           COALESCE((
             SELECT jsonb_agg(group_item)
             FROM jsonb_array_elements(COALESCE(data -> 'tankGroups', '[]'::jsonb)) AS groups(group_item)
             WHERE EXISTS (
               SELECT 1
               FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(group_item -> 'subTanks') = 'array'
                 THEN group_item -> 'subTanks' ELSE '[]'::jsonb END
               ) AS sub_tanks(sub_tank)
               WHERE sub_tank ->> 'id' IN (
                 SELECT stock_item ->> 'subTankId' FROM candidate_stock
               )
             )
           ), '[]'::jsonb) AS tank_groups,
           COALESCE((
             SELECT jsonb_agg(product_item)
             FROM jsonb_array_elements(COALESCE(data -> 'products', '[]'::jsonb)) AS product_rows(product_item)
             WHERE product_item ->> 'id' = (
               SELECT stock_item ->> 'productId' FROM target_stock LIMIT 1
             )
           ), '[]'::jsonb) AS products,
           COALESCE((
             SELECT jsonb_agg(species_item)
             FROM jsonb_array_elements(COALESCE(data -> 'species', '[]'::jsonb)) AS species_rows(species_item)
             WHERE species_item ->> 'id' = (
               SELECT product_item ->> 'speciesId'
               FROM jsonb_array_elements(COALESCE(data -> 'products', '[]'::jsonb)) AS product_rows(product_item)
               WHERE product_item ->> 'id' = (
                 SELECT stock_item ->> 'productId' FROM target_stock LIMIT 1
               )
               LIMIT 1
             )
           ), '[]'::jsonb) AS species,
           COALESCE((SELECT jsonb_agg(order_item) FROM relevant_orders), '[]'::jsonb) AS orders,
           COALESCE((
             SELECT jsonb_agg(shipment_item)
             FROM jsonb_array_elements(COALESCE(data -> 'shipments', '[]'::jsonb)) AS shipment_rows(shipment_item)
             WHERE shipment_item ->> 'orderId' IN (
               SELECT order_item ->> 'id' FROM relevant_orders
             ) OR EXISTS (
               SELECT 1
               FROM jsonb_array_elements_text(
                 CASE WHEN jsonb_typeof(shipment_item -> 'itemStockIds') = 'array'
                   THEN shipment_item -> 'itemStockIds' ELSE '[]'::jsonb END
               ) AS shipment_stock_ids(stock_id)
               WHERE stock_id IN (
                 SELECT stock_item_id FROM candidate_stock_ids
               )
             )
           ), '[]'::jsonb) AS shipments,
           (SELECT count(*)::int FROM target_stock) AS stock_item_count,
           COALESCE((
             SELECT jsonb_agg(stock_item ORDER BY inventory_ordinality)
             FROM candidate_stock
           ), '[]'::jsonb) AS stock,
           COALESCE((
             ${detachedHistory ? `SELECT jsonb_agg(record_item ORDER BY position)
             FROM (SELECT record AS record_item,position FROM app_bio_records WHERE state_id=$1) AS bio_rows` : `SELECT jsonb_agg(record_item)
             FROM jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb)) AS bio_rows(record_item)`}
             WHERE record_item -> 'publicHidden' IS DISTINCT FROM 'true'::jsonb
               AND (record_item ->> 'stockItemId' = $2
               OR (
                 record_item ->> 'stockItemId' IN (
                   SELECT stock_item_id FROM candidate_stock_ids
                 )
                 AND (
                   CASE WHEN jsonb_typeof(record_item -> 'photos') = 'array'
                     THEN jsonb_array_length(record_item -> 'photos') ELSE 0 END > 0
                   OR
                   CASE WHEN jsonb_typeof(record_item -> 'videos') = 'array'
                     THEN jsonb_array_length(record_item -> 'videos') ELSE 0 END > 0
                 )
               ))
           ), '[]'::jsonb) AS bio_records
         FROM source`,
        [stateId, stockItemId]
      );
      const stockItemCount = Number(rows[0]?.stock_item_count ?? 0);
      const projectedState = {
        sites: Array.isArray(rows[0]?.sites) ? rows[0].sites : [],
        species: Array.isArray(rows[0]?.species) ? rows[0].species : [],
        speciesCategoryMajorMap: rows[0]?.species_category_major_map &&
          typeof rows[0].species_category_major_map === "object"
          ? rows[0].species_category_major_map
          : {},
        publicCatalogPolicy: normalizePublicCatalogPolicy(rows[0]?.public_catalog_policy),
        tankGroups: Array.isArray(rows[0]?.tank_groups) ? rows[0].tank_groups : [],
        products: Array.isArray(rows[0]?.products) ? rows[0].products : [],
        orders: Array.isArray(rows[0]?.orders) ? rows[0].orders : [],
        shipments: Array.isArray(rows[0]?.shipments) ? rows[0].shipments : [],
        stock: Array.isArray(rows[0]?.stock) ? rows[0].stock : [],
        bioRecords: Array.isArray(rows[0]?.bio_records) ? rows[0].bio_records : [],
      };
      const bioRecords = stockItemCount === 1
        ? buildPublicBioRecordsForStock(projectedState, requestedSiteId, stockItemId)
        : null;
      storePublicProjection(
        publicBioRecordsCache,
        cacheKey,
        rows[0]?.version,
        bioRecords,
        PUBLIC_BIO_CACHE_MAX_ENTRIES
      );
      replyTimeline(bioRecords);
    } catch (error) {
      sendJson(req, res, Number(error?.statusCode ?? 500), {
        ok: false,
        error: "鱼只记录暂时无法加载，请稍后重试",
      });
    } finally {
      releaseProjectionSlot?.();
    }
    return;
  }

  if (url.pathname === "/api/auth/me" && req.method === "GET") {
    sendJson(req, res, 200, {
      ok: true,
      user: req.auth.user,
      account: authAccountPermissionSummary(req.auth.account),
    });
    return;
  }

  if (url.pathname === "/api/personnel/self-profile" && req.method === "GET") {
    try {
      const { rows } = await pool.query(detachedHistory
        ? `SELECT fields.* ${stateProjection(["personnel", "personnelProfileRequests"])}`
        : "SELECT data FROM app_state WHERE id = $1", [stateId]);
      const state = (detachedHistory ? rows[0] : rows[0]?.data) ?? {};
      refreshLockedMutationAuth(req, state);
      const person = personnelForAuthenticatedAccount(state, req);
      sendJson(req, res, 200, {
        ok: true,
        ...selfProfileResponseForPersonnel(state, person),
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        error: clientErrorText(error) || "本人资料加载失败",
      }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/personnel/self-profile/attachment" && req.method === "POST") {
    let filePath = "";
    let persisted = false;
    let retiredAttachmentIds = [];
    const client = await pool.connect();
    try {
      const kind = normalizePersonnelAttachmentKind(url.searchParams.get("kind"));
      const requesterPersonnelId = String(req.auth?.account?.id ?? "").trim();
      if (!requesterPersonnelId) throw new Error("当前系统账号未绑定人员档案");
      const targetPersonnelId = requesterPersonnelId;
      const mime = normalizeUploadMime(req.headers["content-type"], req.headers["x-file-name"]);
      if (!String(mime).startsWith("image/")) throw new Error("人员资料附件仅支持图片");
      const buffer = await readRawBody(req, Math.min(MAX_IMAGE_UPLOAD_BYTES, MAX_PERSONNEL_ATTACHMENT_BYTES));
      if (buffer.length === 0) throw new Error("上传文件为空");
      validateImageUploadBuffer(buffer, mime);
      let decodedFilename = String(req.headers["x-file-name"] ?? "");
      try {
        decodedFilename = decodeURIComponent(decodedFilename);
      } catch {
        // The sanitizer below still handles a malformed, unescaped header safely.
      }
      const originalName = sanitizeAttachmentFilename(decodedFilename || `人员资料${extensionForMime(mime)}`);
      const attachmentId = `pa-${randomBytes(18).toString("base64url")}`;
      const encrypted = encryptPersonnelAttachmentBuffer(buffer, {
        attachmentId,
        personnelId: targetPersonnelId,
        kind,
        keyring: personnelDataKeyring,
      });
      filePath = privatePersonnelAttachmentPath(uploadDir, attachmentId);
      await mkdir(join(uploadDir, PERSONNEL_PRIVATE_ATTACHMENT_DIRECTORY), { recursive: true });
      await writeFile(filePath, encrypted, { flag: "wx", mode: 0o600 });

      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      const target = (Array.isArray(state.personnel) ? state.personnel : [])
        .find((person) => String(person?.id ?? "") === targetPersonnelId);
      if (!target || isPersonnelResigned(target)) throw new Error("目标人员不存在或已离职");
      const createdAt = new Date().toISOString();
      const lifecycleNow = new Date(createdAt);
      const currentAttachments = currentPersonnelPrivateAttachments(state);
      const retainedAttachments = retireReplaceablePersonnelAttachmentDrafts(currentAttachments, {
        personnelId: targetPersonnelId,
        kind,
        replacementId: attachmentId,
        now: lifecycleNow,
      });
      retiredAttachmentIds = terminalPersonnelAttachmentIds(currentAttachments, retainedAttachments);
      const activeAttachmentCount = retainedAttachments
        .filter((reference) =>
          String(reference?.personnelId ?? "") === targetPersonnelId &&
          ["draft", "pending"].includes(reference?.status)
        ).length;
      if (activeAttachmentCount >= 20) throw new Error("当前人员待处理附件过多，请完成或驳回现有资料申请后再上传");
      const reference = {
        id: attachmentId,
        kind,
        originalName,
        mime,
        size: buffer.length,
        personnelId: targetPersonnelId,
        ownerPersonnelId: targetPersonnelId,
        uploadedByPersonnelId: requesterPersonnelId,
        uploadedBy: authenticatedOperator(req),
        status: "draft",
        createdAt,
        updatedAt: createdAt,
        expiresAt: new Date(lifecycleNow.getTime() + PERSONNEL_ATTACHMENT_DRAFT_RETENTION_MS).toISOString(),
      };
      const operationLog = createOperationLog(
        req,
        "人员管理",
        "上传私密附件",
        `为人员「${target.name || target.personnelNo}」上传${kind === "id_card_front" ? "身份证正面" : kind === "id_card_back" ? "身份证反面" : "学历证明"}`
      );
      const nextState = {
        ...state,
        personnelPrivateAttachments: [reference, ...retainedAttachments],
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(nextState),
      ]);
      await client.query("COMMIT");
      persisted = true;
      await removePersonnelAttachmentFiles(retiredAttachmentIds);
      sendJson(req, res, 200, {
        ok: true,
        attachment: publicPersonnelAttachmentMetadata(reference),
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (filePath && !persisted) await rm(filePath, { force: true }).catch(() => undefined);
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        error: clientErrorText(error) || "人员资料附件上传失败",
      }, { "Cache-Control": "no-store, private" });
    } finally {
      client.release();
    }
    return;
  }

  const personnelAttachmentRoute = url.pathname.match(/^\/api\/personnel\/attachments\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/);
  if (personnelAttachmentRoute && req.method === "GET") {
    const client = await pool.connect();
    try {
      const attachmentId = personnelAttachmentRoute[1];
      const requesterPersonnelId = String(req.auth?.account?.id ?? "").trim();
      const isAdmin = req.auth?.account?.accessRole === "admin" && isPersonnelAccountEnabled(req.auth?.account);
      const download = url.searchParams.get("download") === "1";
      if (download && !isAdmin) {
        const error = new Error("仅管理员可以下载人员私密附件");
        error.statusCode = 403;
        throw error;
      }
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      const reference = findPersonnelAttachmentReference(state, attachmentId);
      assertPersonnelAttachmentReferenceAccess(reference, {
        requesterPersonnelId,
        isAdmin,
        allowOwnerPreview: true,
      });
      const encrypted = await readFile(privatePersonnelAttachmentPath(uploadDir, attachmentId));
      const buffer = decryptPersonnelAttachmentBuffer(encrypted, {
        attachmentId,
        personnelId: reference.personnelId,
        kind: reference.kind,
        keyring: personnelDataKeyring,
      });
      if (isAdmin) {
        const target = (Array.isArray(state.personnel) ? state.personnel : [])
          .find((person) => String(person?.id ?? "") === String(reference.personnelId ?? ""));
        const operationLog = createOperationLog(
          req,
          "人员管理",
          download ? "下载私密附件" : "查看私密附件",
          `${download ? "下载" : "查看"}人员「${target?.name || target?.personnelNo || reference.personnelId}」的${reference.kind === "id_card_front" ? "身份证正面" : reference.kind === "id_card_back" ? "身份证反面" : "学历证明"}`
        );
        await client.query("UPDATE app_state SET data = jsonb_set(data, '{operationLogs}', $2::jsonb, true), updated_at = now() WHERE id = $1", [
          stateId,
          JSON.stringify(pushOperationLog(state.operationLogs, operationLog)),
        ]);
      }
      await client.query("COMMIT");
      const originalName = sanitizeAttachmentFilename(reference.originalName);
      const disposition = download ? "attachment" : "inline";
      res.writeHead(200, {
        "Content-Type": String(reference.mime || "application/octet-stream"),
        "Content-Length": String(buffer.length),
        "Content-Disposition": `${disposition}; filename="personnel-attachment${extensionForMime(reference.mime)}"; filename*=UTF-8''${encodeURIComponent(originalName)}`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      });
      res.end(buffer);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      const status = Number(error?.statusCode ?? (error?.code === "ENOENT" ? 404 : 400));
      sendJson(req, res, status, {
        ok: false,
        error: status === 404 ? "人员资料附件不存在" : (clientErrorText(error) || "人员资料附件读取失败"),
      }, { "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" });
    } finally {
      client.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/self-profile/submit" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const input = body.profile && typeof body.profile === "object" && !Array.isArray(body.profile)
        ? body.profile
        : {};
      if (!Object.prototype.hasOwnProperty.call(body, "baseProfileRevision") ||
          body.baseProfileRevision === "" || body.baseProfileRevision == null) {
        throw new Error("缺少人员资料版本，请刷新后重试");
      }
      const baseProfileRevision = Number(body.baseProfileRevision);
      if (!Number.isSafeInteger(baseProfileRevision) || baseProfileRevision < 0) {
        throw new Error("人员资料版本不正确，请刷新后重试");
      }
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      const person = personnelForAuthenticatedAccount(state, req);
      const currentRevision = profileRevisionForPersonnel(person);
      if (baseProfileRevision !== currentRevision) {
        const error = new Error("正式人员资料已发生变化，请刷新后重新提交");
        error.statusCode = 409;
        throw error;
      }
      const existingPending = currentPersonnelProfileRequests(state)
        .find((request) => request?.status === "pending" && String(request?.personnelId ?? "") === String(person.id));
      if (existingPending) {
        const error = new Error("已有一份人员资料申请等待审批，请勿重复提交");
        error.statusCode = 409;
        throw error;
      }
      const beforeProfile = storedPersonnelSelfProfile(person);
      const proposedProfile = normalizeSubmittedSelfProfile(state, person, input);
      const changedFields = changedPersonnelSelfProfileFields(beforeProfile, proposedProfile);
      if (changedFields.length === 0) {
        const error = new Error("人员资料没有发生变化，无需重复提交");
        error.statusCode = 409;
        throw error;
      }
      const requestId = uid("profile-request");
      const createdAt = new Date().toISOString();
      const request = {
        id: requestId,
        personnelId: String(person.id),
        requesterUsername: String(person.username),
        requesterName: String(person.name),
        status: "pending",
        baseProfileRevision: currentRevision,
        changedFields,
        beforeProfile: encryptPersonnelProfileProposalFields(beforeProfile, person.id, personnelDataKeyring),
        proposedProfile: encryptPersonnelProfileProposalFields(proposedProfile, person.id, personnelDataKeyring),
        createdAt,
      };
      const allAdministrators = activeAdministratorRecipients(state.personnel);
      const otherAdministrators = allAdministrators.filter((recipient) => recipient.personnelId !== String(person.id));
      const uniqueAdministratorSelfReview = otherAdministrators.length === 0 &&
        allAdministrators.length === 1 &&
        allAdministrators[0].personnelId === String(person.id);
      const approvers = otherAdministrators.length > 0 ? otherAdministrators : (uniqueAdministratorSelfReview ? allAdministrators : []);
      if (approvers.length === 0) throw new Error("当前没有可审批人员资料的启用管理员，请先配置管理员账号");
      const ensured = ensurePersonnelProfileApprovalNotifications(currentStationNotifications(state), {
        profileRequestId: requestId,
        notificationIds: approvers.map(() => uid("notice")),
        requesterNotificationId: uid("notice"),
        recipients: approvers,
        requester: { username: person.username, name: person.name },
        createdAt,
        createdBy: person.username,
        createdByName: person.name,
        changedFieldCount: changedFields.length,
      });
      const operationLog = createOperationLog(
        req,
        "人员管理",
        "提交资料审批",
        `人员「${person.name}」（${person.personnelNo || person.id}）提交 ${changedFields.length} 项本人资料修改${uniqueAdministratorSelfReview ? "；当前仅有该管理员账号，允许唯一管理员自审" : ""}`
      );
      const nextState = {
        ...state,
        personnelProfileRequests: [request, ...currentPersonnelProfileRequests(state)].slice(0, 5000),
        personnelPrivateAttachments: updateProfileAttachmentRequestStatuses(
          currentPersonnelPrivateAttachments(state),
          proposedProfile,
          requestId,
          "pending"
        ),
        notifications: ensured.notifications,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(nextState),
      ]);
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        request: personnelProfileRequestSummary(request),
        ...stationNotificationPayloadForAuth(nextState, req, 100),
        message: "人员资料修改申请已提交，等待管理员审批",
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        error: clientErrorText(error) || "人员资料申请提交失败",
      }, { "Cache-Control": "no-store, private" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/stock/adjustment-draft" && (req.method === "GET" || req.method === "POST")) {
    res.setHeader("Cache-Control", "no-store, private");
    let client;
    try {
      if (req.method === "GET") {
        const state = await readInventoryDraftState(pool, stateId);
        sendJson(req, res, 200, { ok: true, draft: authorizedInventoryDraft(req, state, url.searchParams.get("siteId")?.trim()) });
        return;
      }
      const body = JSON.parse(await readBody(req) || "{}");
      if (!body || Array.isArray(body) || typeof body !== "object" ||
          ![undefined, "save", "delete"].includes(body.action)) throw httpError(400, "无效的盘库草稿操作");
      const input = body.action === "delete" ? null : body.draft ?? body;
      if (body.action !== "delete" && (!input || typeof input !== "object" || Array.isArray(input) ||
          !String(input.siteId ?? "").trim() || ![input.additions, input.removeStockIds, input.lines].some(Array.isArray))) {
        throw httpError(400, "缺少盘库场地或明细，请重新核对");
      }
      const draftSite = String(body.draft?.siteId ?? body.siteId ?? "").trim();
      if (draftSite === ALL_SITE_ID || (body.siteId && body.draft?.siteId && body.siteId !== body.draft.siteId)) {
        throw httpError(400, "请核对盘库草稿所属场地");
      }
      client = await pool.connect();
      await client.query("BEGIN");
      const state = await readInventoryDraftState(client, stateId, { lock: true, input });
      const existing = authorizedInventoryDraft(req, state, draftSite);
      const legacy = !Object.hasOwn(body, "expectedVersion");
      checkInventoryDraftVersion(existing, body.draft?.id ?? body.id, body.expectedVersion, { legacy });
      const draft = input ? normalizeInventoryAdjustmentDraft(state, input, req, existing) : null;
      const saved = draft && !legacy ? versionInventoryDraft(draft) : draft;
      const drafts = saved ? replaceInventoryAdjustmentDraft(state, saved)
        : clearInventoryAdjustmentDraft(state, authenticatedOperator(req), existing?.id, existing?.siteId);
      if (saved || existing) await writeInventoryDrafts(client, stateId, drafts);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, draft: saved });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      const status = error.statusCode || (req.method === "GET" ? 500 : 400);
      sendJson(req, res, status, { ok: false, error: status >= 500 ? "盘库草稿加载失败" : clientErrorText(error),
        ...(status === 409 ? { code: "INVENTORY_ADJUSTMENT_DRAFT_CONFLICT" } : {}) });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/notifications" || url.pathname.startsWith("/api/notifications/")) {
    res.setHeader("Cache-Control", "no-store, private");
  }
  if (url.pathname === "/api/notifications" && req.method === "GET") {
    try {
      const countOnly = url.searchParams.get("countOnly") === "1";
      const state = countOnly && detachedHistory
        ? await readInboxCounts(pool, stateId, req.auth.user.username)
        : await readStationNotificationState();
      refreshLockedMutationAuth(req, state);
      const requestedLimit = Number.parseInt(String(url.searchParams.get("limit") ?? "100"), 10);
      const limit = Number.isFinite(requestedLimit)
        ? Math.min(500, Math.max(1, requestedLimit))
        : 100;
      sendJson(req, res, 200, {
        ok: true,
        ...stationNotificationPayloadForAuth(state, req, limit, { countOnly }),
      });
    } catch (error) {
      sendJson(req, res, error.statusCode === 403 ? 403 : 500, { ok: false, error: "站内信加载失败" });
    }
    return;
  }

  if (url.pathname === "/api/notifications/detail" && req.method === "GET") {
    let auditClient;
    let auditTransactionOpen = false;
    let auditOperationLogs = [];
    try {
      const notificationId = String(url.searchParams.get("id") ?? "").trim();
      if (!notificationId) throw new Error("缺少站内信编号");
      let state = await readStationNotificationState();
      let notification = notificationsForRecipient(
        currentStationNotifications(state),
        req.auth?.user?.username
      ).find((item) => String(item?.id ?? "") === notificationId);
      if (!notification || !stationNotificationVisibleForAuth(state, req, notification)) {
        sendJson(req, res, 404, { ok: false, error: "站内信不存在或无权查看" });
        return;
      }
      if (notification.type === "stock_approval") {
        const approvalRequest = currentApprovalRequests(state)
          .find((request) => String(request?.id ?? "") === String(notification.approvalRequestId ?? ""));
        const preliminaryReview = stockApprovalReviewDetails(approvalRequest, state);
        if (preliminaryReview.reviewComplete && preliminaryReview.rebuiltFromPayload) {
          const { rows } = await pool.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
          state = rows[0]?.data ?? state;
        }
      }
      let projectionRequest = req;
      const administratorProfileDetail = notification.type === "personnel_profile_approval" &&
        req.auth?.account?.accessRole === "admin";
      if (administratorProfileDetail) {
        auditClient = await pool.connect();
        await auditClient.query("BEGIN");
        auditTransactionOpen = true;
        state = await readStationNotificationState(auditClient, { forUpdate: true });
        const { rows: operationLogRows } = await auditClient.query(
          "SELECT COALESCE(data->'operationLogs', '[]'::jsonb) AS operation_logs FROM app_state WHERE id = $1",
          [stateId]
        );
        auditOperationLogs = Array.isArray(operationLogRows[0]?.operation_logs)
          ? operationLogRows[0].operation_logs
          : [];
        notification = notificationsForRecipient(
          currentStationNotifications(state),
          req.auth?.user?.username
        ).find((item) => String(item?.id ?? "") === notificationId);
        if (!notification || notification.type !== "personnel_profile_approval") {
          const error = new Error("站内信不存在或无权查看");
          error.statusCode = 404;
          throw error;
        }
        const lockedAccount = (Array.isArray(state.personnel) ? state.personnel : [])
          .find((person) => String(person?.id ?? "") === String(req.auth?.account?.id ?? ""));
        if (!lockedAccount || lockedAccount.accessRole !== "admin" || !isPersonnelAccountEnabled(lockedAccount)) {
          const error = new Error("仅启用中的管理员可以查看人员资料审批明细");
          error.statusCode = 403;
          throw error;
        }
        const profileRequest = currentPersonnelProfileRequests(state)
          .find((request) => String(request?.id ?? "") === String(notification.profileRequestId ?? ""));
        if (!profileRequest) {
          const error = new Error("人员资料申请不存在");
          error.statusCode = 404;
          throw error;
        }
        projectionRequest = {
          auth: {
            ...req.auth,
            account: lockedAccount,
          },
        };
      }
      const requesterOwnProfileNotification = notification.type === "personnel_profile_approval" &&
        notification.notificationRole === "requester" &&
        String(notification.recipientUsername ?? "") === String(req.auth?.user?.username ?? "");
      if (notification.type === "personnel_profile_approval" &&
          req.auth?.account?.accessRole !== "admin" &&
          !requesterOwnProfileNotification) {
        sendJson(req, res, 403, { ok: false, error: "仅管理员可以查看人员资料审批明细" }, {
          "Cache-Control": "no-store, private",
        });
        return;
      }
      const approvalOrder = notification.type === "new_customer_approval"
        ? visibleOrdersForNotificationAuth(state, projectionRequest.auth.account).find(order => order.id === notification.orderId)
        : null;
      const projectedNotification = stationNotificationForAuth(state, projectionRequest, notification, {
        orderMembership: approvalOrder ? await miniMemberships.newCustomerMembership(pool, approvalOrder) : null,
        includeStockDetails: true,
        includeProfileDetails: notification.type === "personnel_profile_approval",
      });
      if (isCustomerApproval(notification) || notification.type === REST_NOTICE) {
        const schedule = notification.type === REST_NOTICE;
        const getDetail = schedule ? scheduleApprovalDetail : customerApprovalDetail;
        const detail = await getDetail(pool, stateId, notification, req.auth.account);
        if (!detail) return sendJson(req, res, 404, { ok: false, error: "申请不存在或无权查看" });
        projectedNotification[schedule ? "scheduleApproval" : "customerApproval"] = detail;
        if (detail.status !== "pending") {
          projectedNotification.canApprove = false;
          projectedNotification.status = "completed";
          projectedNotification.resolution = detail.status;
        }
      }
      if (administratorProfileDetail) {
        const target = (Array.isArray(state.personnel) ? state.personnel : [])
          .find((person) => String(person?.id ?? "") === String(
            currentPersonnelProfileRequests(state)
              .find((request) => String(request?.id ?? "") === String(notification.profileRequestId ?? ""))?.personnelId ?? ""
          ));
        const operationLog = createOperationLog(
          projectionRequest,
          "人员管理",
          "查看审批敏感明细",
          `查看人员「${target?.name || target?.personnelNo || "未知人员"}」的资料审批变更明细（申请 ${notification.profileRequestId}）`
        );
        await auditClient.query(
          "UPDATE app_state SET data = jsonb_set(data, '{operationLogs}', $2::jsonb, true), updated_at = now() WHERE id = $1",
          [stateId, JSON.stringify(pushOperationLog(auditOperationLogs, operationLog))]
        );
        await auditClient.query("COMMIT");
        auditTransactionOpen = false;
      }
      sendJson(req, res, 200, {
        ok: true,
        notification: projectedNotification,
      }, notification.type === "personnel_profile_approval" ? { "Cache-Control": "no-store, private" } : {});
    } catch (error) {
      if (auditTransactionOpen) await auditClient.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        error: clientErrorText(error) || "站内信明细加载失败",
      }, { "Cache-Control": "no-store, private" });
    } finally {
      auditClient?.release();
    }
    return;
  }

  if (url.pathname === "/api/notifications/read" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const ids = body.all === true
        ? []
        : Array.isArray(body.ids)
          ? body.ids
          : body.id
            ? [body.id]
            : [];
      if (body.all !== true && ids.length === 0) throw new Error("请选择要标记的站内信");
      client = await pool.connect();
      await client.query("BEGIN");
      const state = await readStationNotificationState(client, { forUpdate: true });
      refreshLockedMutationAuth(req, state);
      const notificationVisibility = stationNotificationVisibilityContext(state, req);
      const requestedIds = new Set(ids.map(String));
      const visibleIds = notificationsForRecipient(currentStationNotifications(state), req.auth?.user?.username)
        .filter(notification => stationNotificationVisibleForAuth(state, req, notification, notificationVisibility) &&
          (body.all === true || requestedIds.has(String(notification.id))))
        .map(notification => notification.id);
      const marked = visibleIds.length ? markNotificationsRead(
        currentStationNotifications(state), req.auth?.user?.username, visibleIds
      ) : { changed: false, notifications: currentStationNotifications(state) };
      if (marked.changed && detachedHistory) {
        const { sql, params } = planLockedPatch(state, { notifications: marked.notifications }, new Set(["notifications"]));
        await client.query("UPDATE app_state SET data = data || " + sql + ", updated_at = now() WHERE id = $1", [stateId, ...params]);
      } else if (marked.changed) {
        await client.query("UPDATE app_state SET data = jsonb_set(data, '{notifications}', $2::jsonb, true), updated_at = now() WHERE id = $1", [
          stateId,
          JSON.stringify(marked.notifications),
        ]);
      }
      await client.query("COMMIT");
      const visibleNotifications = notificationsForRecipient(marked.notifications, req.auth?.user?.username)
        .filter(notification => stationNotificationVisibleForAuth(state, req, notification, notificationVisibility));
      sendJson(req, res, 200, {
        ok: true,
        unreadCount: visibleNotifications.filter((notification) => !notification?.readAt).length,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "站内信状态更新失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/my-tasks" && req.method === "GET") {
    try {
      const state = normalizePickupShipmentsForState(await readPersonalOrderTasks(pool, stateId, req.auth.account.id));
      const account = refreshLockedOrderMutationAuth(req, state);
      const tasks = personalOrderTasks(state, account, {
        visibleSiteIds: visibleSiteIdsForAccount(account, state),
        defaultSiteId: DEFAULT_SITE_ID,
        settlementFees: orderSettlementFees,
      });
      sendJson(req, res, 200, { ok: true, ...tasks });
    } catch (error) {
      sendJson(req, res, error?.statusCode || 500, { ok: false, error: "我的订单加载失败，请刷新重试" });
    }
    return;
  }

  if (url.pathname === "/api/commissions/me" && req.method === "GET") {
    try {
      const result = await loadReconciledCommissions(req);
      sendJson(req, res, 200, {
        ok: true,
        ...personalCommissionSummary(result.ledger, String(req.auth.account.id), result.month),
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, error?.statusCode || 500, { ok: false, error: clientErrorText(error) || "个人提成加载失败" }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/commissions/summary" && req.method === "GET") {
    try {
      const month = url.searchParams.get("month") || commissionCurrentMonth();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < "2026-10" || month > commissionCurrentMonth()) {
        throw httpError(400, "请选择 2026 年 10 月至本月之间的月份", "COMMISSION_MONTH_INVALID");
      }
      const result = await loadReconciledCommissions(req, () => {
        if (req.auth.account.accessRole !== "admin") throw httpError(403, "仅管理员可以查看提成汇总及团队公共池", "COMMISSION_ADMIN_REQUIRED");
      });
      sendJson(req, res, 200, {
        ok: true,
        ...monthlyCommissionSummary(result.ledger, result.state.personnel, month),
        reviewRequiredOrderCount: new Set(result.diagnostics.filter((item) =>
          item.code !== "PLATFORM_REPLACES_ORDER_PAYMENTS" &&
          result.byOrder.get(item.orderId)?.commissionEligible
        ).map((item) => item.orderId)).size,
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, error?.statusCode || 500, { ok: false, error: clientErrorText(error) || "提成汇总加载失败" }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/finance/overview" && req.method === "GET") {
    try {
      requireFinanceAccessForAuth(req);
      const commissionResult = await loadReconciledCommissions(req, () => requireFinanceAccessForAuth(req), true);
      const state = commissionResult.state;
      const scope = financeSiteScope(
        state,
        req.auth?.account,
        url.searchParams.get("siteId") ?? ALL_SITE_ID
      );
      const [settlementResult, batchResult, transferResult, statementResult, statementBatchResult] = await Promise.all([
        pool.query(
          `SELECT data, batch_id, created_at
           FROM finance_platform_settlements
           WHERE state_id = $1 AND site_id = ANY($2::text[])
           ORDER BY settlement_time DESC, created_at DESC`,
          [stateId, scope.siteIds]
        ),
        pool.query(
          `SELECT id, site_id, file_name, file_hash, imported_at, imported_by,
                  row_count, matched_count, unmatched_count, duplicate_count, totals
           FROM finance_import_batches
           WHERE state_id = $1 AND site_id = ANY($2::text[])
           ORDER BY imported_at DESC
           LIMIT 100`,
          [stateId, scope.siteIds]
        ),
        pool.query(
          `SELECT id, site_id, channel, source_account, target_account,
                  expected_amount, actual_amount, transferred_at, transaction_no,
                  status, import_batch_ids, proof, notes, created_at, created_by,
                  verified_at, verified_by
           FROM finance_account_transfers
           WHERE state_id = $1 AND site_id = ANY($2::text[])
           ORDER BY transferred_at DESC, created_at DESC
           LIMIT 300`,
          [stateId, scope.siteIds]
        ),
        pool.query(
          `SELECT *
           FROM finance_payment_statements
           WHERE state_id = $1 AND site_id = ANY($2::text[])
           ORDER BY occurred_at DESC, created_at DESC
           LIMIT 1000`,
          [stateId, scope.siteIds]
        ),
        pool.query(
          `SELECT *
           FROM finance_statement_import_batches
           WHERE state_id = $1 AND site_id = ANY($2::text[])
           ORDER BY imported_at DESC
           LIMIT 100`,
          [stateId, scope.siteIds]
        ),
      ]);
      const overview = buildFinanceOverview(
          scope.state,
          settlementResult.rows,
          batchResult.rows,
          transferResult.rows,
          statementResult.rows,
          statementBatchResult.rows,
          commissionResult.byOrder,
        );
      if (req.auth.account.accessRole !== "admin") {
        delete overview.summary.commissionTotal;
        for (const order of overview.orders) {
          for (const key of Object.keys(order)) {
            if (/commission/i.test(key)) delete order[key];
          }
        }
      }
      sendJson(req, res, 200, { ok: true, siteId: scope.requested, ...overview }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, 403, { ok: false, error: clientErrorText(error) || "财务数据加载失败" });
    }
    return;
  }

  if (url.pathname === "/api/finance/statements/preview" && req.method === "POST") {
    try {
      requireModulePermissionForAuth(req, "finance", "create");
      const body = JSON.parse(await readBody(req) || "{}");
      const { rows } = await pool.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
      const state = rows[0]?.data ?? {};
      const scope = financeSiteScope(state, req.auth?.account, body.siteId ?? DEFAULT_SITE_ID);
      if (scope.requested === ALL_SITE_ID) throw new Error("导入收款账单前请选择具体场地");
      const paymentMethod = configuredPaymentMethod(state.systemSettings, body.paymentMethodId);
      if (!paymentMethod) throw new Error("所选付款方式未启用或未配置收款账户");
      if (isPlatformPaymentChannel(paymentMethod.channel) || paymentMethod.channel === "cash") {
        throw new Error("平台和现金不通过收款账单导入；平台使用平台结算，现金由订单负责人登记");
      }
      const parsed = parsePaymentStatementCsv(body.csvText, paymentMethod);
      const existing = await pool.query(
        `SELECT fingerprint FROM finance_payment_statements
         WHERE state_id = $1 AND site_id = $2 AND payment_method_id = $3`,
        [stateId, scope.requested, paymentMethod.id]
      );
      const existingFingerprints = new Set(existing.rows.map((row) => String(row?.fingerprint ?? "")));
      const profiles = financeMatchingOrderProfiles(scope.state);
      const previewRows = parsed.records.map((record) => {
        const duplicate = existingFingerprints.has(record.fingerprint);
        const match = duplicate ? { matchedOrderId: "", candidates: [], reason: "该流水已经导入" }
          : matchPaymentStatement(record, profiles);
        const matched = profiles.find((order) => order.id === match.matchedOrderId);
        return {
          rowNumber: record.rowNumber,
          externalTransactionNo: record.externalTransactionNo,
          occurredAt: record.occurredAt,
          amount: record.amount,
          direction: record.direction,
          payerName: record.payerName,
          notes: record.notes,
          duplicate,
          matchedOrderId: match.matchedOrderId,
          matchedOrderNo: matched?.orderNo ?? "",
          matchReason: match.reason,
          candidateCount: match.candidates.length,
        };
      });
      sendJson(req, res, 200, {
        ok: true,
        rowCount: parsed.records.length,
        matchedCount: previewRows.filter((row) => row.matchedOrderId).length,
        unmatchedCount: previewRows.filter((row) => !row.duplicate && !row.matchedOrderId).length,
        duplicateCount: previewRows.filter((row) => row.duplicate).length,
        errors: parsed.errors,
        totals: parsed.totals,
        rows: previewRows.slice(0, 200),
      });
    } catch (error) {
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "收款账单解析失败" });
    }
    return;
  }

  if (url.pathname === "/api/finance/statements/import" && req.method === "POST") {
    let client;
    try {
      requireModulePermissionForAuth(req, "finance", "create");
      const body = JSON.parse(await readBody(req) || "{}");
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      requireModulePermissionForAuth(req, "finance", "create");
      const scope = financeSiteScope(state, req.auth?.account, body.siteId ?? DEFAULT_SITE_ID);
      if (scope.requested === ALL_SITE_ID) throw new Error("导入收款账单前请选择具体场地");
      const paymentMethod = configuredPaymentMethod(state.systemSettings, body.paymentMethodId);
      if (!paymentMethod) throw new Error("所选付款方式未启用或未配置收款账户");
      if (isPlatformPaymentChannel(paymentMethod.channel) || paymentMethod.channel === "cash") {
        throw new Error("平台和现金不通过收款账单导入");
      }
      const parsed = parsePaymentStatementCsv(body.csvText, paymentMethod);
      const duplicateBatch = await client.query(
        `SELECT id, row_count, matched_count, unmatched_count, duplicate_count
         FROM finance_statement_import_batches
         WHERE state_id = $1 AND site_id = $2 AND payment_method_id = $3 AND file_hash = $4`,
        [stateId, scope.requested, paymentMethod.id, parsed.fileHash]
      );
      if (duplicateBatch.rowCount > 0) {
        await client?.query("ROLLBACK");
        const batch = duplicateBatch.rows[0];
        sendJson(req, res, 200, {
          ok: true,
          duplicateFile: true,
          batchId: String(batch.id),
          rowCount: Number(batch.row_count),
          matchedCount: Number(batch.matched_count),
          unmatchedCount: Number(batch.unmatched_count),
          duplicateCount: Number(batch.duplicate_count),
        });
        return;
      }

      const existing = await client.query(
        `SELECT fingerprint FROM finance_payment_statements
         WHERE state_id = $1 AND site_id = $2 AND payment_method_id = $3`,
        [stateId, scope.requested, paymentMethod.id]
      );
      const existingFingerprints = new Set(existing.rows.map((row) => String(row?.fingerprint ?? "")));
      const batchId = uid("statement-batch");
      let nextState = state;
      let matchedCount = 0;
      let unmatchedCount = 0;
      let duplicateCount = 0;

      for (const record of parsed.records) {
        if (existingFingerprints.has(record.fingerprint)) {
          duplicateCount += 1;
          continue;
        }
        existingFingerprints.add(record.fingerprint);
        const profiles = financeMatchingOrderProfiles(siteFilteredState(nextState, scope.requested));
        const match = matchPaymentStatement(record, profiles);
        const statementId = uid("statement");
        const statement = { ...record, id: statementId, siteId: scope.requested };
        let matchedPaymentId = "";
        let matchedVerifiedBy = "";
        if (match.matchedOrderId) {
          const linked = linkStatementToStateOrder(nextState, statement, match.matchedOrderId, "auto", "system");
          nextState = linked.state;
          matchedPaymentId = linked.payment.id;
          if (isPaymentVerified(linked.payment)) matchedVerifiedBy = linked.payment.verifiedBy || "system";
          matchedCount += 1;
        } else {
          unmatchedCount += 1;
        }
        await client.query(
          `INSERT INTO finance_payment_statements (
             id, state_id, site_id, batch_id, payment_method_id, payment_method_name,
             channel, account, fingerprint, external_transaction_no, occurred_at,
             amount, direction, payer_name, notes, raw_data, candidate_orders,
             match_status, match_reason, matched_order_id, matched_payment_id,
             match_method, matched_at, matched_by
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
             $12, $13, $14, $15, $16::jsonb, $17::jsonb,
             $18, $19, $20, $21, $22, $23::timestamptz, $24
           )`,
          [
            statementId, stateId, scope.requested, batchId, paymentMethod.id, paymentMethod.name,
            paymentMethod.channel, paymentMethod.account, record.fingerprint, record.externalTransactionNo,
            record.occurredAt, record.amount, record.direction, record.payerName, record.notes,
            JSON.stringify(record.rawData), JSON.stringify(match.candidates),
            match.matchedOrderId ? "matched" : "unmatched", match.reason, match.matchedOrderId,
            matchedPaymentId, match.matchedOrderId ? "auto" : "",
            match.matchedOrderId ? new Date().toISOString() : null,
            match.matchedOrderId ? "system" : "",
          ]
        );
        if (matchedVerifiedBy) await client.query(
          `UPDATE finance_payment_statements SET match_status = 'verified', verified_at = now(), verified_by = $3 WHERE id = $1 AND state_id = $2`,
          [statementId, stateId, matchedVerifiedBy]
        );
      }

      await client.query(
        `INSERT INTO finance_statement_import_batches (
           id, state_id, site_id, payment_method_id, payment_method_name, channel,
           account, file_name, file_hash, imported_by, row_count, matched_count,
           unmatched_count, duplicate_count, totals
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)`,
        [
          batchId, stateId, scope.requested, paymentMethod.id, paymentMethod.name, paymentMethod.channel,
          paymentMethod.account, String(body.fileName ?? "收款账单.csv"), parsed.fileHash, operator,
          parsed.records.length, matchedCount, unmatchedCount, duplicateCount, JSON.stringify(parsed.totals),
        ]
      );
      const operationLog = createOperationLog(
        req,
        "财务管理",
        "导入收款账单",
        `${paymentMethod.name}「${paymentMethod.account}」导入 ${parsed.records.length} 条，自动匹配 ${matchedCount} 条，待认领 ${unmatchedCount} 条，重复 ${duplicateCount} 条`
      );
      nextState = {
        ...nextState,
        operationLogs: pushOperationLog(nextState.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(await commissionStateForMutation(client, state, nextState)),
      ]);
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        duplicateFile: false,
        batchId,
        rowCount: parsed.records.length,
        matchedCount,
        unmatchedCount,
        duplicateCount,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "收款账单导入失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/finance/statements/link" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const action = String(body.action ?? "link");
      if (!['link', 'unlink'].includes(action)) throw new Error("不支持的账单关联操作");
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      const financeActor = hasModulePermission(req.auth?.account, "finance", "update");
      const statementResult = await client.query(
        `SELECT * FROM finance_payment_statements WHERE id = $1 AND state_id = $2 FOR UPDATE`,
        [String(body.statementId ?? ""), stateId]
      );
      if (statementResult.rowCount === 0) throw new Error("账单流水不存在，请刷新后重试");
      const statementRow = statementResult.rows[0];
      const statement = paymentStatementFromRow(statementRow);
      if (!visibleSiteIdsForAccount(req.auth?.account, state).includes(statement.siteId)) {
        throw new Error("当前账户无权查看该场地账单");
      }

      let nextState = state;
      let detail = "";
      let linkedOrder = null;
      if (action === "unlink") {
        if (!financeActor) throw new Error("只有财务可以解除账单关联");
        if (statement.matchStatus === "verified") throw new Error("已核销流水不能解除关联");
        const currentOrder = (Array.isArray(state.orders) ? state.orders : [])
          .find((order) => String(order?.id ?? "") === statement.matchedOrderId);
        if (!currentOrder) throw new Error("已关联订单不存在，请刷新后重试");
        const payment = (Array.isArray(currentOrder.payments) ? currentOrder.payments : [])
          .find((item) => String(item?.id ?? "") === statement.matchedPaymentId);
        if (payment && isPaymentVerified(payment)) throw new Error("已核销资金记录不能解除关联");
        const nextPayments = statement.direction === "expense" && payment
          ? (Array.isArray(currentOrder.payments) ? currentOrder.payments : []).map((item) => {
            if (String(item?.id ?? "") !== statement.matchedPaymentId) return item;
            const original = item?.statementOriginal && typeof item.statementOriginal === "object"
              ? item.statementOriginal
              : {};
            return normalizePaymentRecord({
              ...item,
              time: original.time || item.time,
              externalTransactionNo: original.externalTransactionNo || "",
              recordSource: original.recordSource || "order",
              notes: original.notes || item.notes,
              statementId: "",
              matchMethod: "",
              statementOriginal: null,
            });
          })
          : (Array.isArray(currentOrder.payments) ? currentOrder.payments : [])
            .filter((item) => String(item?.id ?? "") !== statement.matchedPaymentId);
        linkedOrder = { ...currentOrder, payments: nextPayments };
        nextState = {
          ...state,
          orders: (Array.isArray(state.orders) ? state.orders : []).map((order) =>
            String(order?.id ?? "") === linkedOrder.id ? linkedOrder : order
          ),
        };
        await client.query(
          `UPDATE finance_payment_statements
           SET match_status = 'unmatched', matched_order_id = '', matched_payment_id = '',
               match_method = '', matched_at = NULL, matched_by = '', verified_at = NULL, verified_by = ''
           WHERE id = $1 AND state_id = $2`,
          [statement.id, stateId]
        );
        detail = `流水「${statement.externalTransactionNo || statement.id}」解除与订单「${currentOrder.orderNo}」的关联`;
      } else {
        if (statement.matchStatus !== "unmatched") throw new Error("该流水已经关联订单");
        const orderId = String(body.orderId ?? "").trim();
        const currentOrder = (Array.isArray(state.orders) ? state.orders : [])
          .find((order) => String(order?.id ?? "") === orderId);
        if (!currentOrder) throw new Error("系统订单不存在，请刷新后重试");
        if (!financeActor) {
          requireOrderPermissionForAuth(req, "update");
          assertOrderBusinessMutationOwner(state, currentOrder, req.auth.account);
          const candidateIds = new Set(statement.candidates.map((candidate) => String(candidate?.orderId ?? "")));
          if (!candidateIds.has(orderId)) throw new Error("该流水不是此订单的候选收款，请联系财务处理");
        }
        const method = financeActor ? "finance" : "owner";
        if (body.existingPaymentId && !financeActor) throw httpError(403, "仅财务可以将账单绑定到已核验的付款凭证收款", "PAYMENT_PROOF_FORBIDDEN");
        const linked = linkStatementToStateOrder(state, statement, orderId, method, operator, String(body.existingPaymentId || "").trim());
        nextState = linked.state;
        linkedOrder = linked.order;
        await client.query(
          `UPDATE finance_payment_statements
           SET match_status = 'matched', matched_order_id = $3, matched_payment_id = $4,
               match_method = $5, matched_at = now(), matched_by = $6
           WHERE id = $1 AND state_id = $2`,
          [statement.id, stateId, orderId, linked.payment.id, method, operator]
        );
        if (isPaymentVerified(linked.payment)) await client.query(
          `UPDATE finance_payment_statements SET match_status = 'verified', verified_at = now(), verified_by = $3 WHERE id = $1 AND state_id = $2`,
          [statement.id, stateId, linked.payment.verifiedBy || operator]
        );
        detail = `流水「${statement.externalTransactionNo || statement.id}」关联订单「${linked.order.orderNo}」，待财务核销`;
      }

      const operationLog = createOperationLog(
        req,
        financeActor ? "财务管理" : "订单管理",
        action === "unlink" ? "解除收款关联" : financeActor ? "关联收款流水" : "认领收款流水",
        detail
      );
      nextState = {
        ...nextState,
        operationLogs: pushOperationLog(nextState.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(await commissionStateForMutation(client, state, nextState)),
      ]);
      await refreshStatementBatchMatchCounts(client, statement.batchId);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, order: linkedOrder, orders: nextState.orders, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "账单关联失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/finance/transfers" && req.method === "POST") {
    let client;
    try {
      const body = await externalizeDataUrls(JSON.parse(await readBody(req) || "{}"));
      const action = String(body.action ?? "").trim();
      const permissionAction = action === "add"
        ? "create"
        : action === "update" || action === "verify"
          ? "update"
          : action === "delete"
            ? "delete"
            : "";
      if (!permissionAction) throw new Error("不支持的到账批次操作");
      requireModulePermissionForAuth(req, "finance", permissionAction);
      const operator = authenticatedOperator(req);

      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      requireModulePermissionForAuth(req, "finance", permissionAction);
      const transferId = String(body.id ?? body.transfer?.id ?? "").trim();
      const existingResult = transferId
        ? await client.query(
          `SELECT * FROM finance_account_transfers WHERE id = $1 AND state_id = $2 FOR UPDATE`,
          [transferId, stateId]
        )
        : { rows: [], rowCount: 0 };
      const existing = existingResult.rows[0];

      if (action !== "add" && !existing) throw new Error("到账批次不存在，请刷新后重试");
      const requestedSiteId = action === "add"
        ? body.siteId
        : existing.site_id;
      const scope = financeSiteScope(state, req.auth?.account, requestedSiteId ?? DEFAULT_SITE_ID);
      if (scope.requested === ALL_SITE_ID) throw new Error("登记到账前请选择具体场地");

      let detail = "";
      let savedTransfer = null;
      if (action === "delete") {
        if (existing.status === "verified") throw new Error("已核销到账批次不能删除");
        await client.query("DELETE FROM finance_account_transfers WHERE id = $1 AND state_id = $2", [transferId, stateId]);
        detail = `删除到账批次「${existing.transaction_no || transferId}」¥${Number(existing.actual_amount ?? 0).toFixed(2)}`;
      } else if (action === "verify") {
        if (existing.status === "verified") throw new Error("该到账批次已经核销");
        const verified = await client.query(
          `UPDATE finance_account_transfers
           SET status = 'verified', verified_at = now(), verified_by = $3
           WHERE id = $1 AND state_id = $2
           RETURNING *`,
          [transferId, stateId, operator]
        );
        savedTransfer = financeTransferFromRow(verified.rows[0]);
        detail = `核销到账批次「${existing.transaction_no || transferId}」¥${Number(existing.actual_amount ?? 0).toFixed(2)}`;
      } else {
        if (existing?.status === "verified") throw new Error("已核销到账批次不能修改");
        const input = body.transfer && typeof body.transfer === "object" ? body.transfer : body;
        const channel = normalizePaymentChannel(input.channel ?? existing?.channel);
        if (!channel) throw new Error("请选择资金渠道");
        const sourceAccount = String(input.sourceAccount ?? existing?.source_account ?? "").trim();
        const targetAccount = String(input.targetAccount ?? existing?.target_account ?? "").trim();
        if (!sourceAccount || !targetAccount) throw new Error("请填写转出账户和对公到账账户");
        const actualAmount = normalizeMoney(input.actualAmount ?? existing?.actual_amount, "Actual transfer amount");
        if (actualAmount <= 0) throw new Error("实际到账金额必须大于 0");
        const transferredAt = String(input.transferredAt ?? existing?.transferred_at ?? "").trim();
        if (!transferredAt) throw new Error("请选择到账时间");
        const importBatchIds = [...new Set((Array.isArray(input.importBatchIds)
          ? input.importBatchIds
          : Array.isArray(existing?.import_batch_ids) ? existing.import_batch_ids : [])
          .map(String)
          .filter(Boolean))];
        let expectedAmount = normalizeMoney(input.expectedAmount ?? existing?.expected_amount, "Expected transfer amount");
        if (importBatchIds.length > 0) {
          const batches = await client.query(
            `SELECT id, totals FROM finance_import_batches
             WHERE state_id = $1 AND site_id = $2 AND id = ANY($3::text[])`,
            [stateId, scope.requested, importBatchIds]
          );
          if (batches.rowCount !== importBatchIds.length) throw new Error("所选抖店结算批次不存在或不属于当前场地");
          expectedAmount = roundFinance(batches.rows.reduce(
            (sum, batch) => sum + Number(batch?.totals?.settlementAmount ?? 0),
            0
          ));
          const usedTransfers = await client.query(
            `SELECT id, import_batch_ids FROM finance_account_transfers
             WHERE state_id = $1 AND site_id = $2 AND id <> $3`,
            [stateId, scope.requested, transferId || "__new__"]
          );
          const usedBatchIds = new Set(usedTransfers.rows.flatMap((row) =>
            Array.isArray(row?.import_batch_ids) ? row.import_batch_ids.map(String) : []
          ));
          const duplicateBatch = importBatchIds.find((batchId) => usedBatchIds.has(batchId));
          if (duplicateBatch) throw new Error("所选结算批次已经登记过到账，请勿重复关联");
        }
        const transactionNo = String(input.transactionNo ?? existing?.transaction_no ?? "").trim();
        const proof = Array.isArray(input.proof) ? input.proof : Array.isArray(existing?.proof) ? existing.proof : [];
        const notes = String(input.notes ?? existing?.notes ?? "");
        if (action === "add") {
          const id = String(input.id || uid("finance-transfer"));
          const inserted = await client.query(
            `INSERT INTO finance_account_transfers (
               id, state_id, site_id, channel, source_account, target_account,
               expected_amount, actual_amount, transferred_at, transaction_no,
               status, import_batch_ids, proof, notes, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', $11::jsonb, $12::jsonb, $13, $14)
             RETURNING *`,
            [id, stateId, scope.requested, channel, sourceAccount, targetAccount, expectedAmount,
              actualAmount, transferredAt, transactionNo, JSON.stringify(importBatchIds), JSON.stringify(proof), notes, operator]
          );
          savedTransfer = financeTransferFromRow(inserted.rows[0]);
          detail = `登记${paymentChannelLabel(channel)}到账批次 ¥${actualAmount.toFixed(2)}，待核销`;
        } else {
          const updated = await client.query(
            `UPDATE finance_account_transfers
             SET channel = $3, source_account = $4, target_account = $5,
                 expected_amount = $6, actual_amount = $7, transferred_at = $8,
                 transaction_no = $9, import_batch_ids = $10::jsonb,
                 proof = $11::jsonb, notes = $12
             WHERE id = $1 AND state_id = $2
             RETURNING *`,
            [transferId, stateId, channel, sourceAccount, targetAccount, expectedAmount,
              actualAmount, transferredAt, transactionNo, JSON.stringify(importBatchIds), JSON.stringify(proof), notes]
          );
          savedTransfer = financeTransferFromRow(updated.rows[0]);
          detail = `修改${paymentChannelLabel(channel)}到账批次 ¥${actualAmount.toFixed(2)}`;
        }
      }

      const operationLog = createOperationLog(
        req,
        "财务管理",
        action === "add" ? "添加记录" : action === "update" ? "修改记录" : action === "verify" ? "核销记录" : "删除记录",
        detail
      );
      const nextState = {
        ...state,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(nextState),
      ]);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, transfer: savedTransfer, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "到账批次保存失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (["/api/finance/settings", "/api/finance/order-commission"].includes(url.pathname) && req.method === "POST") {
    sendJson(req, res, 410, {
      ok: false, code: "LEGACY_COMMISSION_SETTINGS_RETIRED",
      error: "旧提成比例设置已停用。2026 年 10 月起使用新客审批和固定提成规则。",
    });
    return;
  }

  if (url.pathname === "/api/finance/douyin/link" && req.method === "POST") {
    let client;
    try {
      requireModulePermissionForAuth(req, "finance", "update");
      const body = JSON.parse(await readBody(req) || "{}");
      const externalOrderNo = normalizeExternalOrderNo(body.externalOrderNo);
      const orderId = String(body.orderId ?? "").trim();
      if (!externalOrderNo || !orderId) throw new Error("缺少抖音订单或系统订单信息");

      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      requireModulePermissionForAuth(req, "finance", "update");
      const scope = financeSiteScope(state, req.auth?.account, body.siteId ?? DEFAULT_SITE_ID);
      if (scope.requested === ALL_SITE_ID) throw new Error("关联订单前请选择具体场地");
      const settlement = await client.query(
        `SELECT id FROM finance_platform_settlements
         WHERE state_id = $1 AND site_id = $2 AND platform = 'douyin' AND external_order_no = $3
         LIMIT 1`,
        [stateId, scope.requested, externalOrderNo]
      );
      if (settlement.rowCount === 0) throw new Error("未找到该抖店结算记录，请刷新后重试");

      const currentOrder = (scope.state.orders ?? []).find((order) => String(order?.id ?? "") === orderId);
      if (!currentOrder) throw new Error("系统订单不存在或当前账户不可见");
      if (isPlatformOrderSource(currentOrder.source) && String(currentOrder.source ?? "").trim() !== "平台下单") {
        throw new Error(`${orderSourceLabel(currentOrder.source)}订单不能关联抖店结算`);
      }
      const existingExternalOrderNo = normalizeExternalOrderNo(currentOrder?.douyinOrderNo);
      if (existingExternalOrderNo && existingExternalOrderNo !== externalOrderNo) {
        throw new Error(`该系统订单已关联抖音订单 ${existingExternalOrderNo}`);
      }
      const conflict = (Array.isArray(state.orders) ? state.orders : []).find((order) =>
        String(order?.id ?? "") !== orderId &&
        String(order?.source ?? "").trim() === "平台下单" &&
        normalizeExternalOrderNo(order?.douyinOrderNo) === externalOrderNo
      );
      if (conflict) throw new Error(`抖音订单已关联到 ${conflict.orderNo || "其他系统订单"}`);
      const configuredDouyinMethod = configuredPaymentMethod(state.systemSettings, "douyin");
      const existingDouyinAccount = normalizePaymentChannel(currentOrder.paymentChannel) === "douyin"
        ? String(currentOrder.paymentAccount ?? "").trim()
        : "";
      const douyinAccount = existingDouyinAccount || configuredDouyinMethod?.account || "";
      if (!douyinAccount) throw new Error("抖音付款方式尚未配置收款账户");
      const preserveDouyinSnapshot = Boolean(existingDouyinAccount);

      const nextOrder = {
        ...currentOrder,
        platformOrderNo: externalOrderNo,
        douyinOrderNo: externalOrderNo,
        ...(!usesOrderCashier(currentOrder) ? {
          paymentMethodId: preserveDouyinSnapshot
            ? String(currentOrder.paymentMethodId ?? "").trim() || undefined
            : configuredDouyinMethod.id,
          paymentMethodName: preserveDouyinSnapshot
            ? String(currentOrder.paymentMethodName ?? "").trim() || paymentChannelLabel("douyin")
            : configuredDouyinMethod.name,
          paymentChannel: "douyin",
          paymentAccount: douyinAccount,
          paymentReference: externalOrderNo,
          } : {}),
      };
      const nextOrders = (Array.isArray(state.orders) ? state.orders : []).map((order) =>
        String(order?.id ?? "") === orderId ? nextOrder : order
      );
      const operationLog = createOperationLog(
        req,
        "财务管理",
        "关联订单",
        `抖音订单「${externalOrderNo}」关联到系统订单「${currentOrder.orderNo}」`
      );
      const nextState = {
        ...state,
        orders: nextOrders,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(await commissionStateForMutation(client, state, nextState)),
      ]);
      await refreshFinanceBatchMatchCounts(client, nextState, scope.requested);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, order: nextOrder, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "订单关联失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/finance/douyin/preview" && req.method === "POST") {
    try {
      requireFinanceAccessForAuth(req);
      const body = JSON.parse(await readBody(req) || "{}");
      const fileName = String(body.fileName ?? "抖店结算.csv").trim() || "抖店结算.csv";
      const parsed = parseDouyinSettlementCsv(body.csvText);
      const { rows } = await pool.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
      const state = rows[0]?.data ?? {};
      const scope = financeSiteScope(state, req.auth?.account, body.siteId ?? DEFAULT_SITE_ID);
      if (scope.requested === ALL_SITE_ID) throw new Error("导入抖店账单前请选择具体场地");
      const orderLookup = financeOrderLookup(scope.state.orders ?? []);
      const [existingBatch, existingRows] = await Promise.all([
        pool.query(
          `SELECT id FROM finance_import_batches
           WHERE state_id = $1 AND site_id = $2 AND platform = 'douyin' AND file_hash = $3
           LIMIT 1`,
          [stateId, scope.requested, parsed.fileHash]
        ),
        pool.query(
          `SELECT fingerprint FROM finance_platform_settlements
           WHERE state_id = $1 AND site_id = $2 AND platform = 'douyin'
             AND fingerprint = ANY($3::text[])`,
          [stateId, scope.requested, parsed.records.map((record) => record.fingerprint)]
        ),
      ]);
      const duplicateFingerprints = new Set(existingRows.rows.map((row) => String(row.fingerprint)));
      const previewRows = parsed.records.map((record) => {
        const matchedOrder = orderLookup.get(record.externalOrderNo);
        return {
          rowNumber: record.rowNumber,
          externalOrderNo: record.externalOrderNo,
          settlementTime: record.settlementTime,
          productName: record.productName,
          orderTotal: record.orderTotal,
          incomeTotal: record.incomeTotal,
          refundTotal: Math.abs(record.preSettlementRefund),
          platformFees: Math.abs(record.expenseTotal),
          settlementAmount: record.settlementAmount,
          matchedOrderId: matchedOrder ? String(matchedOrder.id ?? "") : "",
          matchedOrderNo: matchedOrder ? String(matchedOrder.orderNo ?? "") : "",
          duplicate: duplicateFingerprints.has(record.fingerprint),
          formulaMatches: record.formulaMatches,
        };
      });
      sendJson(req, res, 200, {
        ok: true,
        fileName,
        fileHash: parsed.fileHash,
        rowCount: parsed.records.length,
        matchedCount: previewRows.filter((row) => row.matchedOrderId).length,
        unmatchedCount: previewRows.filter((row) => !row.matchedOrderId).length,
        duplicateCount: previewRows.filter((row) => row.duplicate).length,
        formulaMismatchCount: previewRows.filter((row) => !row.formulaMatches).length,
        duplicateFile: existingBatch.rowCount > 0,
        errors: parsed.errors,
        totals: parsed.totals,
        rows: previewRows.slice(0, 500),
      });
    } catch (error) {
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "抖店账单解析失败" });
    }
    return;
  }

  if (url.pathname === "/api/finance/douyin/import" && req.method === "POST") {
    let client;
    try {
      requireModulePermissionForAuth(req, "finance", "create");
      const body = JSON.parse(await readBody(req) || "{}");
      const fileName = String(body.fileName ?? "抖店结算.csv").trim() || "抖店结算.csv";
      const parsed = parseDouyinSettlementCsv(body.csvText);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      requireModulePermissionForAuth(req, "finance", "create");
      const scope = financeSiteScope(state, req.auth?.account, body.siteId ?? DEFAULT_SITE_ID);
      if (scope.requested === ALL_SITE_ID) throw new Error("导入抖店账单前请选择具体场地");
      const duplicateBatch = await client.query(
        `SELECT id, row_count, matched_count, unmatched_count, duplicate_count, totals
         FROM finance_import_batches
         WHERE state_id = $1 AND site_id = $2 AND platform = 'douyin' AND file_hash = $3
         LIMIT 1`,
        [stateId, scope.requested, parsed.fileHash]
      );
      if (duplicateBatch.rowCount > 0) {
        await client?.query("ROLLBACK");
        const batch = duplicateBatch.rows[0];
        sendJson(req, res, 200, {
          ok: true,
          duplicateFile: true,
          batchId: String(batch.id),
          rowCount: Number(batch.row_count ?? 0),
          matchedCount: Number(batch.matched_count ?? 0),
          unmatchedCount: Number(batch.unmatched_count ?? 0),
          duplicateCount: Number(batch.duplicate_count ?? 0),
          totals: batch.totals ?? {},
        });
        return;
      }

      const existingRows = await client.query(
        `SELECT fingerprint FROM finance_platform_settlements
         WHERE state_id = $1 AND site_id = $2 AND platform = 'douyin'
           AND fingerprint = ANY($3::text[])`,
        [stateId, scope.requested, parsed.records.map((record) => record.fingerprint)]
      );
      const duplicateFingerprints = new Set(existingRows.rows.map((row) => String(row.fingerprint)));
      const records = parsed.records.filter((record) => !duplicateFingerprints.has(record.fingerprint));
      const orderLookup = financeOrderLookup(scope.state.orders ?? []);
      const matchedCount = records.filter((record) => orderLookup.has(record.externalOrderNo)).length;
      const unmatchedCount = records.length - matchedCount;
      const batchId = uid("finance-batch");
      const operator = authenticatedOperator(req);

      await client.query(
        `INSERT INTO finance_import_batches (
           id, state_id, site_id, platform, file_name, file_hash, imported_by,
           row_count, matched_count, unmatched_count, duplicate_count, totals
         ) VALUES ($1, $2, $3, 'douyin', $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
        [
          batchId,
          stateId,
          scope.requested,
          fileName,
          parsed.fileHash,
          operator,
          records.length,
          matchedCount,
          unmatchedCount,
          parsed.records.length - records.length,
          JSON.stringify(parsed.totals),
        ]
      );
      for (const record of records) {
        await client.query(
          `INSERT INTO finance_platform_settlements (
             id, state_id, site_id, batch_id, platform, fingerprint,
             external_order_no, sub_order_no, settlement_time, order_time, data
           ) VALUES ($1, $2, $3, $4, 'douyin', $5, $6, $7, $8, $9, $10::jsonb)`,
          [
            uid("finance-row"),
            stateId,
            scope.requested,
            batchId,
            record.fingerprint,
            record.externalOrderNo,
            record.subOrderNo,
            record.settlementTime,
            record.orderTime,
            JSON.stringify(record),
          ]
        );
      }
      const operationLog = createOperationLog(
        req,
        "财务管理",
        "导入记录",
        `导入抖店结算文件「${fileName}」${records.length} 条，匹配 ${matchedCount} 条，未匹配 ${unmatchedCount} 条`
      );
      const nextState = {
        ...state,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(await commissionStateForMutation(client, state, nextState)),
      ]);
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        duplicateFile: false,
        batchId,
        rowCount: records.length,
        matchedCount,
        unmatchedCount,
        duplicateCount: parsed.records.length - records.length,
        totals: parsed.totals,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "抖店账单导入失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/profile-requests/decision" && req.method === "POST") {
    let client;
    try {
      requireAdminForAuth(req, "仅管理员可以审批人员资料");
      const body = JSON.parse(await readBody(req) || "{}");
      const requestId = String(body.requestId ?? body.profileRequestId ?? "").trim();
      const decision = String(body.decision ?? "").trim();
      const note = normalizedPersonnelText(body.note, "处理说明", 500);
      if (!requestId) throw new Error("缺少人员资料申请编号");
      if (!['approve', 'reject'].includes(decision)) throw new Error("人员资料审批决定不正确");
      if (decision === "reject" && !note) throw new Error("驳回人员资料时请填写处理说明");
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      const requests = currentPersonnelProfileRequests(state);
      const request = requests.find((item) => String(item?.id ?? "") === requestId);
      if (!request) {
        const error = new Error("人员资料申请不存在");
        error.statusCode = 404;
        throw error;
      }
      if (request.status !== "pending") {
        const error = new Error("该人员资料申请已被处理，请勿重复操作");
        error.statusCode = 409;
        throw error;
      }
      const personnel = Array.isArray(state.personnel) ? state.personnel : [];
      const target = personnel.find((person) => String(person?.id ?? "") === String(request.personnelId ?? ""));
      const approverPersonnelId = String(req.auth?.account?.id ?? "");
      const selfReview = approverPersonnelId && approverPersonnelId === String(request.personnelId ?? "");
      if (selfReview) {
        const otherActiveAdministrators = activeAdministratorRecipients(personnel)
          .filter((recipient) => recipient.personnelId !== approverPersonnelId);
        if (otherActiveAdministrators.length > 0) {
          const error = new Error("存在其他启用管理员时，不能审批自己的人员资料");
          error.statusCode = 403;
          throw error;
        }
        if (req.auth?.account?.accessRole !== "admin") {
          const error = new Error("只有唯一启用管理员才可自审人员资料");
          error.statusCode = 403;
          throw error;
        }
      }

      const resolvedAt = new Date().toISOString();
      let nextPersonnel = personnel;
      let nextOrders = Array.isArray(state.orders) ? state.orders : [];
      let nextAttachments = currentPersonnelPrivateAttachments(state);
      let retiredAttachmentIds = [];
      let resolvedRequest;
      if (decision === "approve") {
        if (!target || isPersonnelResigned(target)) throw new Error("目标人员不存在或已离职，不能批准资料变更");
        if (profileRevisionForPersonnel(target) !== Number(request.baseProfileRevision ?? 0)) {
          const error = new Error("正式人员资料版本已变化，不能覆盖更新后的资料；请驳回后让申请人重新提交");
          error.statusCode = 409;
          throw error;
        }
        const decryptedProposal = decryptPersonnelProfileProposalFields(
          request.proposedProfile,
          request.personnelId,
          personnelDataKeyring
        );
        const canonicalProposal = { ...decryptedProposal };
        for (const field of PERSONNEL_PROFILE_ATTACHMENT_FIELDS) {
          const attachmentId = String(decryptedProposal?.[field]?.id ?? "");
          const reference = findPersonnelAttachmentReference(state, attachmentId);
          if (!reference ||
              String(reference.personnelId ?? "") !== String(target.id) ||
              reference.kind !== attachmentKindForPersonnelProfileField(field)) {
            throw new Error("人员资料附件不存在、归属错误或类型不匹配");
          }
          const currentAttachmentId = String(target?.[field]?.id ?? "");
          const requestOwnsPendingReference = reference.status === "pending" &&
            String(reference.profileRequestId ?? "") === requestId;
          const unchangedApprovedReference = reference.status === "approved" && attachmentId === currentAttachmentId;
          if (!requestOwnsPendingReference && !unchangedApprovedReference) {
            throw new Error("人员资料附件状态已变化，请驳回后重新提交");
          }
          canonicalProposal[field] = publicPersonnelAttachmentMetadata(reference);
        }
        const normalizedProposal = normalizePersonnelSelfProfile(canonicalProposal, { requireComplete: true });
        Object.assign(normalizedProposal, normalizePersonnelSensitiveFields(normalizedProposal));
        assertPersonnelSelfProfileComplete(normalizedProposal);
        // This approval only applies fields owned by the employee. Employment
        // and account fields belong to the administrator workflow, so their
        // completeness must not block an otherwise valid self-profile change.
        const encryptedSensitive = encryptPersonnelSensitiveFields(normalizedProposal, target.id, personnelDataKeyring);
        const nextPerson = applyApprovedPersonnelSelfProfile(target, normalizedProposal, encryptedSensitive);
        nextPersonnel = personnel.map((person) => String(person?.id ?? "") === String(target.id) ? nextPerson : person);
        if (String(nextPerson.name ?? "") !== String(target.name ?? "")) {
          nextOrders = nextOrders.map((order) => {
            const linkedPersonnelId = String(order?.contactPersonnelId ?? "").trim();
            if (linkedPersonnelId === String(target.id)) return { ...order, contactPerson: nextPerson.name };
            if (linkedPersonnelId) return order;
            const reference = String(order?.contactPerson ?? "").trim();
            if (!reference) return order;
            const matches = personnel.filter((person) =>
              String(person?.name ?? "").trim() === reference ||
              String(person?.username ?? "").trim() === reference
            );
            if (matches.length !== 1 || String(matches[0]?.id ?? "") !== String(target.id)) return order;
            return { ...order, contactPersonnelId: String(target.id), contactPerson: nextPerson.name };
          });
        }
        const attachmentsBeforeApproval = nextAttachments;
        nextAttachments = finalizeApprovedProfileAttachments(
          nextAttachments,
          storedPersonnelSelfProfile(target),
          normalizedProposal,
          requestId,
          new Date(resolvedAt)
        );
        retiredAttachmentIds = terminalPersonnelAttachmentIds(attachmentsBeforeApproval, nextAttachments);
        resolvedRequest = {
          ...request,
          status: "approved",
          resolvedAt,
          resolvedBy: authenticatedOperator(req),
          resolvedByPersonnelId: approverPersonnelId,
          resolutionNote: note,
          appliedProfileRevision: nextPerson.profileRevision,
        };
      } else {
        nextAttachments = updateProfileAttachmentRequestStatuses(
          nextAttachments,
          decryptPersonnelProfileProposalFields(request.proposedProfile, request.personnelId, personnelDataKeyring),
          requestId,
          "rejected"
        );
        resolvedRequest = {
          ...request,
          status: "rejected",
          resolvedAt,
          resolvedBy: authenticatedOperator(req),
          resolvedByPersonnelId: approverPersonnelId,
          resolutionNote: note,
        };
      }
      const resolvedNotifications = resolvePersonnelProfileApprovalNotifications(
        currentStationNotifications(state),
        requestId,
        {
          resolution: decision === "approve" ? "approved" : "rejected",
          resolvedAt,
          resolvedBy: authenticatedOperator(req),
          resolvedByName: authenticatedOperatorName(req),
          resolutionNote: note,
        }
      );
      const targetLabel = target?.name || request.requesterName || request.personnelId;
      const operationLog = createOperationLog(
        req,
        "人员管理",
        decision === "approve" ? "批准资料修改" : "驳回资料修改",
        `${decision === "approve" ? "批准" : "驳回"}人员「${targetLabel}」的资料修改申请${selfReview ? "（唯一启用管理员自审）" : ""}${note ? "；审批说明已保存在受控申请记录中" : ""}`
      );
      const nextState = {
        ...state,
        personnel: nextPersonnel,
        orders: nextOrders,
        personnelPrivateAttachments: nextAttachments,
        personnelProfileRequests: requests.map((item) => item === request ? resolvedRequest : item),
        notifications: resolvedNotifications.notifications,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(await commissionStateForMutation(client, state, nextState)),
      ]);
      await client.query("COMMIT");
      await removePersonnelAttachmentFiles(retiredAttachmentIds);
      sendJson(req, res, 200, {
        ok: true,
        ...stationNotificationPayloadForAuth(nextState, req, 100),
        personnel: sanitizePersonnelForResponse(nextPersonnel, req),
        operationLog,
        message: decision === "approve" ? "人员资料已批准并生效" : "人员资料申请已驳回",
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        error: clientErrorText(error) || "人员资料审批处理失败",
      }, { "Cache-Control": "no-store, private" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/sensitive" && req.method === "POST") {
    let client;
    try {
      requireAdminForAuth(req, "仅管理员可以查看证件与工资账户信息");
      const body = JSON.parse(await readBody(req) || "{}");
      const personnelId = String(body.id ?? body.personnelId ?? "").trim();
      if (!personnelId) throw new Error("缺少人员 ID");
      client = await pool.connect();
      await client.query("BEGIN");
      const { state, save } = await lockPersonnelEdit(client, stateId);
      refreshLockedMutationAuth(req, state);
      const personnel = Array.isArray(state.personnel) ? state.personnel : [];
      const target = personnel.find((person) => String(person?.id ?? "") === personnelId);
      if (!target) throw new Error("人员不存在或已被删除");
      const sensitive = {
        ...decryptPersonnelSensitiveFields(target, personnelDataKeyring),
        idCardFrontAttachment: publicPersonnelAttachmentMetadata(target.idCardFrontAttachment),
        idCardBackAttachment: publicPersonnelAttachmentMetadata(target.idCardBackAttachment),
        educationProofAttachment: publicPersonnelAttachmentMetadata(target.educationProofAttachment),
      };
      const operationLog = createOperationLog(
        req,
        "人员管理",
        "查看敏感档案",
        `查看人员「${target.name || target.personnelNo}」（${target.personnelNo || target.id}）的证件与工资账户信息`
      );
      const nextState = {
        ...state,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await save(nextState);
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        personnelId,
        sensitive,
        sensitiveRevision: personnelSensitiveRevision(target),
        operationLog,
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, { ok: false, error: clientErrorText(error) || "读取人员敏感档案失败" }, {
        "Cache-Control": "no-store, private",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/save" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const incoming = body.personnel && typeof body.personnel === "object" ? body.personnel : body;
      const incomingId = String(incoming?.id ?? "").trim();
      requireAdminForAuth(req, "仅管理员可以维护人员档案和登录账号");
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      refreshLockedMutationAuth(req, state);
      const personnel = Array.isArray(state.personnel) ? state.personnel : [];
      const orders = Array.isArray(state.orders) ? state.orders : [];
      const existing = incomingId
        ? personnel.find((person) => String(person?.id ?? "") === incomingId)
        : null;
      if (incomingId && !existing) throw new Error("人员不存在或已被删除");
      if (existing && String(incoming?.sensitiveRevision ?? "").trim() !== personnelSensitiveRevision(existing)) {
        throw new Error("敏感档案已发生变化或尚未完整加载，请重新打开人员档案后再保存");
      }
      const nextPerson = await normalizePersonnelInput(incoming, existing, state);
      const retiredPersonnelUsernames = Array.isArray(state.retiredPersonnelUsernames)
        ? state.retiredPersonnelUsernames.map((value) => String(value ?? "").trim()).filter(Boolean)
        : [];
      if (nextPerson.username && retiredPersonnelUsernames.includes(nextPerson.username) &&
          nextPerson.username !== String(existing?.username ?? "")) {
        throw new Error("该登录账号曾被其他人员使用，为防止接管历史数据不能重复启用");
      }
      const duplicate = nextPerson.username && personnel.find((person) =>
        String(person?.id ?? "") !== nextPerson.id &&
        String(person?.username ?? "").trim() === nextPerson.username
      );
      if (duplicate) throw new Error("登录账号不能重复");
      const duplicatePersonnelNo = personnel.find((person) =>
        String(person?.id ?? "") !== nextPerson.id &&
        String(person?.personnelNo ?? "").trim() === nextPerson.personnelNo
      );
      if (duplicatePersonnelNo) throw new Error("人员编号不能重复");
      if (existing?.username === req.auth.user.username &&
          (nextPerson.accessRole !== "admin" || !nextPerson.accountEnabled)) {
        throw new Error("不能停用当前管理员或把当前管理员改为普通账号");
      }
      if (existing?.accessRole === "admin" && isPersonnelAccountEnabled(existing) &&
          (nextPerson.accessRole !== "admin" || !nextPerson.accountEnabled) &&
          countAdmins(personnel, existing.id) === 0) {
        throw new Error("至少需要保留一个管理员账号");
      }

      const nextPersonnel = existing
        ? personnel.map((person) => String(person?.id ?? "") === nextPerson.id ? nextPerson : person)
        : [...personnel, nextPerson];
      const previousUsername = String(existing?.username ?? "").trim();
      const usernameChanged = Boolean(existing) && previousUsername !== nextPerson.username;
      const migratedNotifications = usernameChanged
        ? currentStationNotifications(state).map((notification) =>
            String(notification?.recipientUsername ?? "") === previousUsername
              ? {
                  ...notification,
                  recipientUsername: nextPerson.username,
                  recipientName: nextPerson.name,
                }
              : notification
          )
        : currentStationNotifications(state);
      const nextInventoryAdjustmentDrafts = usernameChanged
        ? currentInventoryAdjustmentDrafts(state).map((draft) =>
            String(draft?.createdBy ?? "") === previousUsername
              ? { ...draft, createdBy: nextPerson.username, createdByName: nextPerson.name }
              : draft
          )
        : currentInventoryAdjustmentDrafts(state);
      const nextPersonnelProfileRequests = usernameChanged
        ? currentPersonnelProfileRequests(state).map((request) =>
            String(request?.personnelId ?? "") === String(nextPerson.id)
              ? { ...request, requesterUsername: nextPerson.username, requesterName: nextPerson.name }
              : request
          )
        : currentPersonnelProfileRequests(state);
      let nextNotifications = ensurePendingPersonnelProfileApprovalFanout(
        migratedNotifications,
        nextPersonnelProfileRequests,
        nextPersonnel
      );
      if (nextPerson.accessRole === "admin" && isPersonnelAccountEnabled(nextPerson) &&
          (!existing || existing.accessRole !== "admin" || !isPersonnelAccountEnabled(existing))) {
        nextNotifications = await pendingCustomerApprovals(client, stateId, nextPersonnel, nextNotifications, Boolean(miniProgramAppId));
        nextNotifications = await pendingScheduleApprovals(client, stateId, nextPersonnel, nextNotifications);
      }
      const nextRetiredPersonnelUsernames = usernameChanged && previousUsername
        ? [...new Set([...retiredPersonnelUsernames, previousUsername])]
        : retiredPersonnelUsernames;
      const nextOrders = existing
        ? orders.map((order) => {
            const linkedPersonnelId = String(order?.contactPersonnelId ?? "").trim();
            if (linkedPersonnelId === String(existing.id ?? "")) {
              return { ...order, contactPerson: nextPerson.name };
            }
            if (linkedPersonnelId) return order;
            const reference = String(order?.contactPerson ?? "").trim();
            if (!reference) return order;
            const matches = personnel.filter((person) =>
              String(person?.name ?? "").trim() === reference ||
              String(person?.username ?? "").trim() === reference
            );
            if (matches.length !== 1 || String(matches[0]?.id ?? "") !== String(existing.id ?? "")) return order;
            return {
              ...order,
              contactPersonnelId: String(existing.id),
              contactPerson: nextPerson.name,
            };
          })
        : orders;
      const operationLog = createOperationLog(
        req,
        "人员管理",
        existing ? "修改记录" : "添加记录",
        `${existing ? "修改" : "新增"}人员档案「${nextPerson.name}」（${nextPerson.personnelNo}）${nextPerson.username ? `，账号 ${nextPerson.username}` : "，未开通账号"}`
      );
      const nextState = {
        ...state,
        personnel: nextPersonnel,
        orders: nextOrders,
        notifications: nextNotifications,
        inventoryAdjustmentDrafts: nextInventoryAdjustmentDrafts,
        personnelProfileRequests: nextPersonnelProfileRequests,
        retiredPersonnelUsernames: nextRetiredPersonnelUsernames,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query(
        `INSERT INTO app_state (id, data, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (id)
         DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [stateId, JSON.stringify(await commissionStateForMutation(client, state, nextState))]
      );
      await client.query("COMMIT");
      const currentUserChanged = Boolean(existing) && previousUsername === String(req.auth?.user?.username ?? "");
      const replacementUser = currentUserChanged ? publicUserFromAccount(nextPerson, nextState) : null;
      const replacementSession = replacementUser ? createAuthToken(replacementUser, nextPerson) : null;
      sendJson(req, res, 200, {
        ok: true,
        personnel: sanitizePersonnelForResponse(nextPersonnel, req),
        orders: nextOrders,
        operationLog,
        ...(replacementSession ? {
          user: replacementUser,
          token: replacementSession.token,
          expiresAt: replacementSession.expiresAt,
        } : {}),
      }, replacementSession ? { "Set-Cookie": authCookieHeader(replacementSession.token, replacementSession.expiresAt) } : {});
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "保存人员失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/delete" && req.method === "POST") {
    let client;
    try {
      requireAdminForAuth(req, "仅管理员可以删除误录的人员档案");
      const body = JSON.parse(await readBody(req) || "{}");
      const deleteId = String(body.id ?? body.deleteId ?? "").trim();
      if (!deleteId) throw new Error("缺少人员 ID");
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      const personnel = Array.isArray(state.personnel) ? state.personnel : [];
      const target = personnel.find((person) => String(person?.id ?? "") === deleteId);
      if (!target) throw new Error("人员不存在或已被删除");
      if (target.username === req.auth.user.username) throw new Error("当前登录人员不能删除");
      if (target.accessRole === "admin" && isPersonnelAccountEnabled(target) && countAdmins(personnel, target.id) === 0) {
        throw new Error("至少需要保留一个管理员账号");
      }
      if (personnelHasBusinessHistory(await loadHistory(client, stateId, { ...state }), target) || (await client.query(
        "SELECT 1 FROM customer_service_owners WHERE state_id=$1 AND owner_id=$2 LIMIT 1", [stateId, deleteId]
      )).rowCount) {
        throw new Error("该人员已有业务或操作历史，不能彻底删除，请改为办理离职");
      }
      const nextPersonnel = personnel.filter((person) => String(person?.id ?? "") !== deleteId);
      const operationLog = createOperationLog(
        req,
        "人员管理",
        "删除记录",
        `删除人员档案「${target.name || target.username}」（${target.personnelNo || target.username}）`
      );
      const nextState = {
        ...state,
        personnel: nextPersonnel,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query(
        `INSERT INTO app_state (id, data, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (id)
         DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [stateId, JSON.stringify(nextState)]
      );
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        personnel: sanitizePersonnelForResponse(nextPersonnel, req),
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "删除人员失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/resign" && req.method === "POST") {
    let client;
    try {
      requireAdminForAuth(req, "仅管理员可以办理人员离职");
      const body = JSON.parse(await readBody(req) || "{}");
      const targetId = String(body.id ?? body.personnelId ?? "").trim();
      if (!targetId) throw new Error("缺少人员 ID");
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      const personnel = Array.isArray(state.personnel) ? state.personnel : [];
      const target = personnel.find((person) => String(person?.id ?? "") === targetId);
      if (!target) throw new Error("人员不存在或已被删除");
      if (isPersonnelResigned(target)) throw new Error("该人员已经离职");
      if (target.username === req.auth.user.username) throw new Error("当前登录人员不能设为离职");
      if (target.accessRole === "admin" && isPersonnelAccountEnabled(target) && countAdmins(personnel, target.id) === 0) {
        throw new Error("至少需要保留一个在职管理员账号");
      }
      const resignedAt = nowDatetimeInChina();
      const nextPersonnel = personnel.map((person) =>
        String(person?.id ?? "") === targetId
          ? {
              ...person,
              accountEnabled: false,
              sessionVersion: sessionVersionForAccount(person) + 1,
              employmentStatus: "resigned",
              resignedAt,
            }
          : person
      );
      const operationLog = createOperationLog(
        req,
        "人员管理",
        "修改记录",
        `办理人员「${target.name || target.username}」（${target.personnelNo || target.username}）离职，并停用登录账号`
      );
      const nextState = {
        ...state,
        personnel: nextPersonnel,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query(
        `INSERT INTO app_state (id, data, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (id)
         DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [stateId, JSON.stringify(nextState)]
      );
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        personnel: sanitizePersonnelForResponse(nextPersonnel, req),
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "离职操作失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/permissions" && req.method === "POST") {
    let client;
    try {
      requireAdminForAuth(req, "仅管理员可以配置账号权限");
      const body = JSON.parse(await readBody(req) || "{}");
      const targetId = String(body.id ?? body.personnelId ?? "").trim();
      if (!targetId) throw new Error("缺少人员 ID");
      client = await pool.connect();
      await client.query("BEGIN");
      const { state, save } = await lockPersonnelEdit(client, stateId);
      refreshLockedMutationAuth(req, state);
      const personnel = Array.isArray(state.personnel) ? state.personnel : [];
      const target = personnel.find((person) => String(person?.id ?? "") === targetId);
      if (!target) throw new Error("人员不存在或已被删除");
      if (!hasPersonnelAccount(target)) throw new Error("该人员尚未开通登录账号");
      if (isPersonnelResigned(target)) throw new Error("离职账号不能修改权限");
      if (isInventoryOnly(target)) throw new Error("仅查看库存明细的账号不能配置其他权限");
      const nextPermissions = target.accessRole === "admin"
        ? fullPermissionsValue()
        : permissionsForAccountRole(target.accessRole, normalizePermissionsForStorage(body.permissions));
      const nextPersonnel = personnel.map((person) =>
        String(person?.id ?? "") === targetId ? { ...person, permissions: nextPermissions } : person
      );
      const operationLog = createOperationLog(
        req,
        "权限管理",
        "修改记录",
        `修改「${target.name || target.username}」的模块权限`
      );
      const nextState = {
        ...state,
        personnel: nextPersonnel,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await save(nextState);
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        personnel: sanitizePersonnelForResponse(nextPersonnel, req),
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, { ok: false, error: clientErrorText(error) || "保存权限失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/personnel/password" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const targetId = String(body.targetId ?? body.id ?? "").trim();
      const newPassword = String(body.newPassword ?? "");
      if (!newPassword) throw new Error("请输入新密码");
      if (newPassword.length < 6) throw new Error("新密码至少 6 位");
      client = await pool.connect();
      await client.query("BEGIN");
      const { state, save } = await lockPersonnelEdit(client, stateId);
      refreshLockedMutationAuth(req, state);
      const personnel = Array.isArray(state.personnel) ? state.personnel : [];
      const target = targetId
        ? personnel.find((person) => String(person?.id ?? "") === targetId)
        : personnel.find((person) => String(person?.username ?? "") === req.auth.user.username);
      if (!target) throw new Error("人员不存在或已被删除");
      if (!hasPersonnelAccount(target)) throw new Error("该人员尚未开通登录账号");
      const adminReset = Boolean(targetId) && req.auth.account?.accessRole === "admin";
      if (isPersonnelResigned(target)) throw new Error("离职账号不能修改登录密码");
      if (!isPersonnelAccountEnabled(target) && !adminReset) throw new Error("停用账号不能自行修改登录密码");
      if (adminReset) {
        requireAdminForAuth(req, "仅管理员可以重置其他账号的密码");
      } else {
        if (target.username !== req.auth.user.username) throw new Error("只能修改自己的密码");
        if (!await verifyPassword(target.password, String(body.oldPassword ?? ""))) throw new Error("原密码不正确");
      }
      const upgradedPassword = await hashPassword(newPassword);
      const nextPersonnel = personnel.map((person) =>
        String(person?.id ?? "") === String(target.id ?? "")
          ? {
              ...person,
              password: upgradedPassword,
              sessionVersion: sessionVersionForAccount(person) + 1,
            }
          : person
      );
      const operationLog = createOperationLog(
        req,
        "人员管理",
        "修改记录",
        adminReset
          ? `管理员重置「${target.name || target.username}」的登录密码`
          : `修改自己的登录密码`
      );
      const nextState = {
        ...state,
        personnel: nextPersonnel,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await save(nextState);
      await client.query("COMMIT");
      const updatedTarget = nextPersonnel.find((person) => String(person?.id ?? "") === String(target.id ?? ""));
      const currentUserChanged = updatedTarget?.username === req.auth.user.username;
      const replacementUser = currentUserChanged ? publicUserFromAccount(updatedTarget) : null;
      const replacementSession = replacementUser ? createAuthToken(replacementUser, updatedTarget) : null;
      sendJson(req, res, 200, {
        ok: true,
        personnel: sanitizePersonnelForResponse(nextPersonnel, req),
        operationLog,
        ...(replacementSession ? {
          user: replacementUser,
          token: replacementSession.token,
          expiresAt: replacementSession.expiresAt,
        } : {}),
      }, replacementSession ? { "Set-Cookie": authCookieHeader(replacementSession.token, replacementSession.expiresAt) } : {});
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, { ok: false, error: clientErrorText(error) || "修改密码失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/assistant/config" && req.method === "GET") {
    sendJson(req, res, 200, assistantPublicConfig());
    return;
  }

  if (url.pathname === "/api/assistant/chat" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const message = String(body.message ?? "").trim();
      const requestedSiteId = normalizeSiteScope(body.siteId ?? ALL_SITE_ID);
      const operator = authenticatedOperator(req);
      const notifyFeishu = Boolean(body.notifyFeishu);
      if (!message) {
        sendJson(req, res, 400, { ok: false, error: "请输入要询问 AI 助手的问题" });
        return;
      }

      const { rows } = await pool.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
      const rawState = rows[0]?.data ?? {};
      const account = req.auth?.account ?? {};
      const siteId = resolveAssistantSiteScope({
        requestedSiteId,
        accessRole: account.accessRole,
        visibleSiteIds: visibleSiteIdsForAccount(account, rawState),
      });
      const visibleState = siteVisibilityFilteredState(rawState, account);
      const result = await answerAssistantQuestion({
        message,
        state: visibleState,
        siteId,
        source: "web",
      });

      let feishu = { ok: false, skipped: true };
      if (notifyFeishu) {
        feishu = await sendFeishuWebhookText([
          `鱼房 AI 助手（${operator}）`,
          `问题：${message}`,
          "",
          result.answer,
        ].join("\n"));
      }

      sendJson(req, res, 200, {
        ok: true,
        answer: result.answer,
        aiConfigured: result.aiConfigured,
        model: result.model,
        usage: result.usage ?? null,
        feishuNotified: Boolean(feishu.ok),
        feishuError: feishu.ok || feishu.skipped ? null : feishu.error,
      });
    } catch (error) {
      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "AI assistant request failed" });
    }
    return;
  }

  if (url.pathname === "/api/media/upload" && req.method === "POST") {
    let releaseTranscodeSlot = null;
    let releaseVideoUploadSlot = null;
    let videoTempDir = "";
    let videoDerivativeSourcePath = "";
    let mediaKind = "media";
    try {
      const startedAt = Date.now();
      const mime = normalizeUploadMime(req.headers["content-type"], req.headers["x-file-name"]);
      const isImage = isSupportedImageMime(mime);
      const isVideo = SUPPORTED_VIDEO_MIMES.has(mime);
      const preserveOriginal = preserveOriginalVideoRequested(req.headers["x-preserve-original"], isVideo);
      mediaKind = isVideo ? "video" : (isImage ? "image" : "media");
      if (!isImage && !isVideo) {
        sendJson(req, res, 400, { ok: false, error: "只支持上传图片或视频文件" });
        return;
      }
      const maxBytes = isVideo ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES;
      let receivedBytes = 0;
      let mediaUrl = "";
      let storedMime = mime;
      let storedBytes = 0;
      let processingMode = "original";
      let videoMetadata = null;
      let receiveFinishedAt = startedAt;
      let processFinishedAt = startedAt;

      if (isVideo) {
        releaseVideoUploadSlot = await videoUploadLimiter.acquire();
        videoTempDir = await mkdtemp(join(tmpdir(), "fishroom-video-upload-"));
        const inputPath = join(videoTempDir, `input${extensionForMime(mime)}`);
        receivedBytes = await readRawBodyToFile(req, inputPath, maxBytes);
        receiveFinishedAt = Date.now();
        if (receivedBytes > 0 && preserveOriginal) {
          releaseTranscodeSlot = await videoTranscodeLimiter.acquire();
          videoMetadata = await inspectPreservedVideoFile(inputPath, mime, {
            ffprobePath: FFPROBE_PATH, ffmpegPath: FFMPEG_PATH, timeoutMs: VIDEO_TRANSCODE_TIMEOUT_MS,
          });
          processingMode = "original-preserved";
          processFinishedAt = Date.now();
          storedBytes = receivedBytes;
          mediaUrl = await storeOriginalMediaFile(inputPath, storedMime);
          videoDerivativeSourcePath = inputPath;
        } else if (receivedBytes > 0 && TRANSCODE_VIDEO_UPLOADS) {
          releaseTranscodeSlot = await videoTranscodeLimiter.acquire();
          const processed = await prepareWechatVideoFile(inputPath, join(videoTempDir, "wechat.mp4"));
          storedMime = "video/mp4";
          processingMode = processed.mode;
          processFinishedAt = Date.now();
          storedBytes = (await stat(processed.outputPath)).size;
          mediaUrl = await storeOriginalMediaFile(processed.outputPath, storedMime);
          videoDerivativeSourcePath = processed.outputPath;
        } else if (receivedBytes > 0) {
          processFinishedAt = Date.now();
          storedBytes = receivedBytes;
          mediaUrl = await storeOriginalMediaFile(inputPath, storedMime);
          videoDerivativeSourcePath = inputPath;
        }
      } else {
        const buffer = await readRawBody(req, maxBytes);
        receivedBytes = buffer.length;
        receiveFinishedAt = Date.now();
        if (receivedBytes > 0) validateImageUploadBuffer(buffer, mime);
        mediaUrl = receivedBytes > 0 ? await uploadOriginalMedia(buffer, mime) : "";
        storedBytes = receivedBytes;
        processFinishedAt = receiveFinishedAt;
      }

      if (receivedBytes === 0) {
        sendJson(req, res, 400, { ok: false, error: "上传文件为空" });
        return;
      }
      const finishedAt = Date.now();
      const uploadTimingHeader = [
          `receive;dur=${Math.max(0, receiveFinishedAt - startedAt)}`,
          `process;dur=${Math.max(0, processFinishedAt - receiveFinishedAt)}`,
          `store;dur=${Math.max(0, finishedAt - processFinishedAt)}`,
          `total;dur=${Math.max(0, finishedAt - startedAt)}`,
        ].join(", ");
      const posterUrl = isVideo && mediaUrl
        ? publicVideoDerivativeUrl(mediaUrl, VIDEO_DERIVATIVE_KINDS.poster)
        : "";
      const previewUrl = isVideo && mediaUrl
        ? publicVideoDerivativeUrl(mediaUrl, VIDEO_DERIVATIVE_KINDS.preview)
        : "";
      const playbackUrl = isVideo && mediaUrl
        ? publicVideoDerivativeUrl(mediaUrl, VIDEO_DERIVATIVE_KINDS.playback)
        : "";
      sendJson(req, res, 200, {
        ok: true,
        url: mediaUrl,
        mime: storedMime,
        size: receivedBytes,
        storedSize: storedBytes,
        processingMode,
        storage: cosReady() ? "cos" : "local",
        ...(isVideo ? {
          originalPreserved: preserveOriginal,
          ...(videoMetadata ? { videoMetadata } : {}),
          derivativeStatus: posterUrl && previewUrl && playbackUrl ? "processing" : "unavailable",
          posterUrl,
          previewUrl,
          playbackUrl,
        } : {}),
      }, { "Server-Timing": uploadTimingHeader });
      if (isVideo && mediaUrl && videoDerivativeSourcePath) {
        // The original upload is already complete. Transfer temporary-file
        // cleanup to detached, bounded derivative tasks so response latency
        // does not include poster, preview, or playback encoding.
        const cleanupDir = videoTempDir;
        videoTempDir = "";
        scheduleVideoDerivativeGeneration(mediaUrl, videoDerivativeSourcePath, cleanupDir);
      }
    } catch (error) {
      const status = [400, 413, 503].includes(error?.statusCode) ? error.statusCode : 500;
      console.error(`Media upload failed (${mediaKind}):`, diagnosticCode(error));
      sendJson(req, res, status, {
        ok: false,
        error: status === 413
          ? `上传文件过大，当前限制为图片 ${Math.round(MAX_IMAGE_UPLOAD_BYTES / 1024 / 1024)}MB、视频 ${Math.round(MAX_VIDEO_UPLOAD_BYTES / 1024 / 1024)}MB`
          : (status === 500
              ? (mediaKind === "video" ? "视频上传失败，请稍后重试" : "媒体上传失败，请稍后重试")
              : (clientErrorText(error) || "媒体上传失败")),
      });
    } finally {
      releaseTranscodeSlot?.();
      releaseVideoUploadSlot?.();
      if (videoTempDir) await rm(videoTempDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return;
  }

  // Internal playback fallback stays authenticated; cloud test never needs to open public media routes.
  if (url.pathname === "/api/media/video-playback" && ["GET", "HEAD"].includes(req.method)) {
    try {
      const source = String(url.searchParams.get("url") ?? "").trim();
      if (!videoDerivativeSourceDescriptor(source)) throw httpError(400, "视频来源无效");
      const paths = await ensureVideoPlayback(source);
      if (!req.aborted && !res.destroyed) {
        await sendVideoDerivativeFile(req, res, paths.playbackPath, VIDEO_DERIVATIVE_KINDS.playback, "no-store, private");
      }
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      const status = [400, 404, 413, 415, 503].includes(error?.statusCode) ? error.statusCode : 502;
      sendJson(req, res, status, { error: status === 404 ? "原视频不存在" : status === 400 ? "视频来源无效" : "兼容视频暂不可用，请稍后重试" }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (cloudTestEnabled && req.method === "GET" && ["/api/media/cos", "/api/media/cos-url"].includes(url.pathname)) {
    try {
      const media = await resolveCloudTestMedia(String(url.searchParams.get("url") ?? ""));
      if (url.pathname === "/api/media/cos") {
        res.writeHead(302, { Location: media.url, "Cache-Control": "no-store, private" });
        res.end();
      } else sendJson(req, res, 200, media, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, error.statusCode || 503, { error: error.statusCode ? clientErrorText(error) : "测试环境历史媒体暂不可用" }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/media/cos" && req.method === "GET") {
    const key = cosKeyFromUrl(url.searchParams.get("url") ?? "");
    if (!key) {
      sendJson(req, res, 400, { error: "Invalid COS media URL" });
      return;
    }
    void sendCosObject(req, res, key, "private, max-age=3600", {
      wechatVideo: url.searchParams.get("wechatVideo") === "1",
    });
    return;
  }

  if (url.pathname === "/api/media/cos-url" && req.method === "GET") {
    try {
      const key = cosKeyFromUrl(url.searchParams.get("url") ?? "");
      if (!key) {
        sendJson(req, res, 400, { error: "Invalid COS media URL" }, { "Cache-Control": "no-store, private" });
        return;
      }
      const previewQuery = url.searchParams.get("preview") === "image"
        ? imagePreviewQuery(url.searchParams.get("width"))
        : "";
      const signedUrl = await signedCosObjectUrl(key, previewQuery);
      if (!signedUrl) {
        sendJson(req, res, 503, { error: "COS is not configured" }, { "Cache-Control": "no-store, private" });
        return;
      }
      sendJson(req, res, 200, { url: signedUrl, expiresIn: 3600 }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, 502, { error: "Failed to sign COS media URL" }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/bio-records/media-download-url" && req.method === "GET") {
    try {
      const stockItemId = String(url.searchParams.get("stockItemId") ?? "").trim();
      const recordId = String(url.searchParams.get("recordId") ?? "").trim();
      const mediaUrl = String(url.searchParams.get("url") ?? "").trim();
      const mediaType = url.searchParams.get("mediaType") === "image" ? "image" : "video";
      if (!stockItemId || !recordId || !mediaUrl) {
        throw httpError(400, "下载参数不完整");
      }
      await requireBioRecordMediaDownloadAccess(req, {
        stockItemId,
        recordId,
        mediaUrl,
        mediaType,
      });

      const requestedName = sanitizeAttachmentFilename(
        url.searchParams.get("filename") || (mediaType === "image" ? "fishroom-photo.jpg" : "fishroom-video.mp4")
      );
      const cosKey = cosKeyFromUrl(mediaUrl);
      let downloadUrl = "";
      let expiresIn = 0;
      if (cosKey) {
        downloadUrl = await signedCosObjectUrl(cosKey, {
          expires: 5 * 60,
          query: {
            "response-content-disposition": mediaAttachmentDisposition(
              requestedName,
              mediaType === "image" ? ".jpg" : ".mp4"
            ),
          },
        });
        expiresIn = 5 * 60;
      } else {
        const localPath = localUploadPathFromUrl(mediaUrl);
        if (!localPath) throw httpError(404, "媒体不存在或无权下载");
        const localInfo = await stat(localPath).catch(() => null);
        if (!localInfo?.isFile()) throw httpError(404, "媒体不存在或无权下载");
        const params = new URLSearchParams({ download: "1", filename: requestedName });
        downloadUrl = `${mediaUrl.split("?", 1)[0]}?${params.toString()}`;
      }
      if (!downloadUrl) throw httpError(503, "下载地址生成失败，请稍后重试");
      sendJson(req, res, 200, { ok: true, url: downloadUrl, expiresIn }, {
        "Cache-Control": "no-store, private",
      });
    } catch (error) {
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        error: clientErrorText(error) || "下载地址生成失败",
        ...(error?.code ? { code: error.code } : {}),
      });
    }
    return;
  }

  if (url.pathname === "/api/login-data" && req.method === "GET") {
    const { rows } = await pool.query("SELECT data -> 'personnel' AS personnel FROM app_state WHERE id = $1", [stateId]);
    sendJson(req, res, 200, { personnel: sanitizePersonnelForLoginData(rows[0]?.personnel ?? [], req) });
    return;
  }

  if ((url.pathname === "/api/batches/detail" || url.pathname === "/api/batches/fish-history" || url.pathname === "/api/batches/order-detail") && req.method === "GET") {
    try {
      const history = url.pathname === "/api/batches/fish-history";
      const orderDetail = url.pathname === "/api/batches/order-detail";
      const query = parseBatchDetailQuery(url.searchParams, { history, orderDetail });
      // Batch browsing has no create/update/delete requirement. Authorize its
      // persisted site before loading fish, sales, or maintenance evidence.
      const authResult = await pool.query(
        `SELECT data -> 'sites' AS sites, data -> 'batches' AS batches
         FROM app_state WHERE id = $1`,
        [stateId]
      );
      const authState = { sites: authResult.rows[0]?.sites ?? [], batches: authResult.rows[0]?.batches ?? [] };
      requireVisibleSiteForAuth(req, authState, query.siteId, "不能查看未授权场地的采购批次");
      const matchingBatches = authState.batches.filter((batch) => String(batch?.id ?? "") === query.batchId);
      if (matchingBatches.length > 1) throw httpError(409, "采购批次编号不唯一，无法安全查看");
      if (matchingBatches.length !== 1 || normalizeSiteId(matchingBatches[0]?.siteId) !== query.siteId) {
        throw httpError(404, "采购批次不存在或无权查看");
      }
      const result = orderDetail
        ? await pool.query(PURCHASE_BATCH_ORDER_DETAIL_SQL, [stateId, query.batchId, query.orderId, visibleSiteIdsForAccount(req.auth?.account, authState)])
        : await pool.query(PURCHASE_BATCH_DETAIL_SQL, [stateId, query.batchId, history ? query.stockItemId : ""]);
      const row = result.rows[0] ?? {};
      if (orderDetail && Number(row.order_id_count ?? 0) > 1) throw httpError(409, "订单编号不唯一，无法安全关联");
      const state = {
        sites: row.sites, tankGroups: row.tank_groups, batches: row.batches, products: row.products,
        species: row.species, stock: row.stock, orders: row.orders, shipments: row.shipments,
        bioRecords: row.bio_records, lossRecords: row.loss_records, approvalRequests: row.approval_requests, customers: row.customers,
      };
      const options = { ...query, visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, state), isAdmin: req.auth?.account?.accessRole === "admin" };
      const detail = orderDetail ? buildPurchaseBatchOrderDetail(state, options, orderSettlementFees) : history ? buildPurchaseBatchFishHistory(state, options) : buildPurchaseBatchDetail(state, options);
      sendJson(req, res, 200, { ...detail, version: row.version ?? null }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      const statusCode = Number(error?.statusCode ?? 500);
      if (statusCode >= 500) console.error("Failed to load purchase batch detail:", diagnosticCode(error));
      sendJson(req, res, statusCode, { ok: false, error: statusCode >= 500 ? "采购批次明细加载失败" : clientErrorText(error), ...(error?.code ? { code: error.code } : {}) }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/batches/revenue-metrics" && req.method === "GET") {
    const requestedSiteId = String(url.searchParams.get("siteId") ?? "").trim();
    if (!requestedSiteId || requestedSiteId === ALL_SITE_ID) {
      sendJson(req, res, 400, {
        ok: false,
        error: "查看采购批次回款前请选择具体场地",
      }, { "Cache-Control": "no-store, private" });
      return;
    }
    try {
      const { rows } = await pool.query(
        `SELECT revision::text AS version,
                data -> 'sites' AS sites,
                data -> 'tankGroups' AS tank_groups,
                data -> 'batches' AS batches,
                data -> 'products' AS products,
                data -> 'species' AS species,
                data -> 'stock' AS stock,
                data -> 'orders' AS orders,
                data -> 'shipments' AS shipments
         FROM app_state
         WHERE id = $1`,
        [stateId]
      );
      const row = rows[0] ?? {};
      const state = normalizePickupShipmentsForState({
        sites: Array.isArray(row.sites) ? row.sites : [],
        tankGroups: Array.isArray(row.tank_groups) ? row.tank_groups : [],
        batches: Array.isArray(row.batches) ? row.batches : [],
        products: Array.isArray(row.products) ? row.products : [],
        species: Array.isArray(row.species) ? row.species : [],
        stock: Array.isArray(row.stock) ? row.stock : [],
        orders: Array.isArray(row.orders) ? row.orders : [],
        shipments: Array.isArray(row.shipments) ? row.shipments : [],
      });
      const siteId = requireVisibleSiteForAuth(
        req,
        state,
        requestedSiteId,
        "不能查看未授权场地的采购批次"
      );
      // A batch can be sold on an order opened elsewhere. Keep the complete
      // authorized order for allocation, then count only this batch site's fish.
      const visibleSiteIds = visibleSiteIdsForAccount(req.auth.account, state);
      const batches = state.batches.filter(batch => matchesSite(batch, siteId));
      const batchSites = new Map(state.batches.map(batch => [String(batch?.id ?? "").trim(), normalizeSiteId(batch?.siteId)]));
      const orders = state.orders.filter(order => matchesAnyVisibleSite(order, visibleSiteIds));
      const orderIds = new Set(orders.map(order => order?.id));
      const restrictedStockIds = new Set();
      const stock = state.stock.filter(item => {
        if (visibleSiteIds.includes(stockSiteId(state, item))) return true;
        restrictedStockIds.add(String(item?.id ?? ""));
        return false;
      });
      const settlementResult = await pool.query(
        `SELECT external_order_no, site_id,
                COUNT(*)::int AS row_count,
                COALESCE(SUM(
                  CASE
                    WHEN jsonb_typeof(data -> 'incomeTotal') = 'number'
                    THEN (data ->> 'incomeTotal')::numeric
                    ELSE 0
                  END
                ), 0)::text AS income_total
         FROM finance_platform_settlements
         WHERE state_id = $1 AND site_id = ANY($2::text[]) AND platform = 'douyin'
         GROUP BY external_order_no, site_id`,
        [stateId, visibleSiteIds]
      );
      const result = buildBatchRevenueMetrics({
        batches,
        stock,
        orders,
        shipments: state.shipments.filter(shipment => orderIds.has(shipment?.orderId) &&
          (!shipment?.siteId || matchesAnyVisibleSite(shipment, visibleSiteIds))),
        platformSettlements: settlementResult.rows,
        includeItem: (item, line, order) => !restrictedStockIds.has(item.saleStockItemId) &&
          (batchSites.get(item.batchId) ?? normalizeSiteId(line?.saleSiteId || order.siteId)) === siteId,
      });
      // Batch membership survives a transfer. Use the authoritative full stock
      // and lifecycle state, but disclose values only for authorized locations.
      const valuations = buildBatchStockValuations({
        ...state,
        batches,
        visibleSiteIds,
      });
      const valuationByBatch = new Map(valuations.metrics.map((metric) => [metric.batchId, metric]));
      result.metrics = result.metrics.map((metric) => ({ ...metric, valuation: valuationByBatch.get(metric.batchId) }));
      sendJson(req, res, 200, {
        ok: true,
        siteId,
        version: row.version ?? null,
        ...result,
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      const statusCode = Number(error?.statusCode ?? 500);
      if (statusCode >= 500) console.error("Failed to load batch revenue metrics:", diagnosticCode(error));
      sendJson(req, res, statusCode, {
        ok: false,
        error: statusCode >= 500 ? "采购批次回款加载失败" : error?.message || "采购批次回款加载失败",
      }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/dashboard-summary" && req.method === "GET") {
    res.setHeader("Cache-Control", "no-store, private");
    if (!isPersonnelAccountEnabled(req.auth?.account) || req.auth?.account?.accessRole !== "admin") {
      sendJson(req, res, 403, { error: "仅管理员可以查看看板" });
      return;
    }
    let dateRange;
    try {
      dateRange = resolveDashboardDateRange({
        startDate: url.searchParams.get("startDate"),
        endDate: url.searchParams.get("endDate"),
        financeDays: url.searchParams.get("financeDays") ?? url.searchParams.get("days"),
      }, todayInChina());
    } catch (error) {
      sendJson(req, res, 400, { error: clientErrorText(error) || "日期范围无效" });
      return;
    }
    const fields = ["sites", "species", "products", "tankGroups", "stock", "orders", "shipments", "personnel", "batches", "lossRecords", "customers"];
    const { rows } = await pool.query(`SELECT fields.* ${stateProjection(fields)}`, [stateId]);
    const row = rows[0] ?? {};
    refreshLockedMutationAuth(req, row);
    const data = siteVisibilityFilteredState({
      sites: Array.isArray(row.sites) ? row.sites : [],
      species: Array.isArray(row.species) ? row.species : [],
      products: Array.isArray(row.products) ? row.products : [],
      tankGroups: Array.isArray(row.tankGroups) ? row.tankGroups : [],
      batches: Array.isArray(row.batches) ? row.batches : [],
      stock: Array.isArray(row.stock) ? row.stock : [],
      lossRecords: Array.isArray(row.lossRecords) ? row.lossRecords : [],
      orders: Array.isArray(row.orders) ? row.orders : [],
      shipments: Array.isArray(row.shipments) ? row.shipments : [],
      customers: Array.isArray(row.customers) ? row.customers : [],
      personnel: Array.isArray(row.personnel) ? row.personnel : [],
    }, req.auth?.account);
    sendJson(req, res, 200, {
      summary: buildDashboardSummary(data, {
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
        siteId: url.searchParams.get("siteId") ?? ALL_SITE_ID,
      }),
    });
    return;
  }

  if (url.pathname === "/api/dashboard-focus" && req.method === "GET") {
    res.setHeader("Cache-Control", "no-store, private");
    if (!isPersonnelAccountEnabled(req.auth?.account) || req.auth?.account?.accessRole !== "admin") {
      sendJson(req, res, 403, { error: "仅管理员可以查看看板" });
      return;
    }
    const mode = url.searchParams.get("mode") === "product" ? "product" : "species";
    const focusId = String(url.searchParams.get("id") ?? "").trim();
    if (!focusId) {
      sendJson(req, res, 400, { error: "Missing dashboard focus id" });
      return;
    }
    const fields = ["sites", "species", "products", "tankGroups", "stock", "orders", "shipments", "personnel"];
    const { rows } = await pool.query(`SELECT fields.* ${stateProjection(fields)}`, [stateId]);
    const row = rows[0] ?? {};
    refreshLockedMutationAuth(req, row);
    const visibleState = siteVisibilityFilteredState({
      sites: Array.isArray(row.sites) ? row.sites : [],
      species: Array.isArray(row.species) ? row.species : [],
      products: Array.isArray(row.products) ? row.products : [],
      tankGroups: Array.isArray(row.tankGroups) ? row.tankGroups : [],
      stock: Array.isArray(row.stock) ? row.stock : [],
      orders: Array.isArray(row.orders) ? row.orders : [],
      shipments: Array.isArray(row.shipments) ? row.shipments : [],
    }, req.auth?.account);
    const scopedState = siteFilteredState(
      visibleState,
      url.searchParams.get("siteId") ?? ALL_SITE_ID
    );
    const focus = buildDashboardFocusDetail({
      mode,
      id: focusId,
      today: todayInChina(),
      species: scopedState.species,
      products: scopedState.products,
      stock: scopedState.stock,
      orders: ordersForSalesSite(visibleState.orders, normalizeSiteScope(url.searchParams.get("siteId") ?? ALL_SITE_ID)),
      outStockIds: shippedOutStockIds(scopedState),
    });
    if (!focus) {
      sendJson(req, res, 404, { error: "Dashboard focus item not found" });
      return;
    }
    sendJson(req, res, 200, { focus });
    return;
  }

  if (url.pathname === "/api/state" && req.method === "GET") {
    const { rows } = await pool.query(historyRead("SELECT data FROM app_state WHERE id = $1"), [stateId]);
    sendJson(req, res, 200, { data: sanitizeStateForResponse(rows[0]?.data ?? null, req) });
    return;
  }

  if (url.pathname === "/api/state/version" && req.method === "GET") {
    const { rows } = await pool.query("SELECT revision::text AS version FROM app_state WHERE id = $1", [stateId]);
    sendJson(req, res, 200, {
      version: rows[0]?.version ?? null,
    }, { "Cache-Control": "no-store, private" });
    return;
  }

  if (url.pathname === "/api/state/slice" && req.method === "GET") {
    try {
      const keys = parseStateKeys(url.searchParams.get("keys") ?? "");
      if (keys.length === 0) {
        sendJson(req, res, 400, { error: "Missing state slice keys" });
        return;
      }
      const plan = planStateSliceDependencies(keys);
      const blocks = negotiateSlice(req.headers["x-fishroom-slice"], bearerTokenFromRequest(req), keys, url.searchParams.get("lite"));
      if (blocks && req.headers["x-fishroom-slice"].includes(".")) {
        const { rows: [current] } = await pool.query("SELECT revision::text AS version FROM app_state WHERE id = $1", [stateId]);
        const unchanged = blocks.unchanged(current?.version);
        if (unchanged) { sendJson(req, res, 200, unchanged); return; }
      }
      // Re-read the account in the same snapshot as the requested data. A
      // permission change between initial authentication and SQL must apply.
      const projectionKeys = blocks && !plan.queryKeys.includes("personnel") ? [...plan.queryKeys, "personnel"] : plan.queryKeys;
      const { rows } = await pool.query(
        `SELECT revision::text AS version, fields.*${keys.includes("batches") ? `, ${BATCH_RECEIVED_IDS_SQL}` : ""}
         ${stateProjection(projectionKeys)}`,
        [stateId]
      );
      const lite = new Set(String(url.searchParams.get("lite") ?? "").split(",").map((item) => item.trim()).filter(Boolean));
      const row = rows[0] ?? {};
      if (blocks) refreshLockedMutationAuth(req, row);
      const projectedState = Object.fromEntries(plan.queryKeys.map((key) => [key, row[key] ?? null]));
      if (keys.includes("batches")) projectedState._batchReceivedIds = row.batch_received_ids ?? [];
      const data = sanitizeStateForResponse(projectedState, req);
      const picked = pickState(data, plan.requestedKeys, { liteSpecies: lite.has("species") });
      if (keys.includes("stock")) picked.inventoryProjection = data.inventoryProjection;
      if (keys.includes("batches")) picked.batchEditLocks = data.batchEditLocks;
      if (blocks) {
        sendJsonPayload(req, res, 200, () => blocks.serialize(picked, row.version, authorizedJsonReplacer(req)));
      } else {
        sendJson(req, res, 200, { data: picked, version: row.version ?? null });
      }
    } catch (error) {
      sendJson(req, res, error.statusCode || 400, { error: clientErrorText(error) });
    }
    return;
  }

  if (url.pathname === "/api/stock/status-history" && req.method === "GET") {
    try {
      const { stockItemId, offset, limit, eventType = "" } = stockStatusHistoryPageQuery(url.searchParams);
      const { rows } = await pool.query(STOCK_STATUS_HISTORY_SQL, [stateId, stockItemId, limit, offset, eventType]);
      const row = rows[0] ?? {};
      const stockItem = row.stock_item;
      const state = { personnel: row.personnel, sites: row.sites, tankGroups: row.tank_groups,
        stock: stockItem ? [stockItem] : [] };
      refreshLockedMutationAuth(req, state, { code: "STATUS_HISTORY_ACCOUNT_CHANGED" });
      const canReadHealthHistory = ["daily", "stockIn"].some((module) => ["create", "update", "delete"].some((action) =>
        hasModulePermission(req.auth?.account, module, action)));
      const canReadOrderReleaseHistory = eventType === "order_release" && ["create", "update", "delete"].some((action) =>
        hasModulePermission(req.auth?.account, "orders", action));
      if (!canReadHealthHistory && !canReadOrderReleaseHistory) {
        throw httpError(403, "当前账户没有查看鱼只状态记录的权限", "PERMISSION_FORBIDDEN");
      }
      if (Number(row.stock_item_count) > 1) throw httpError(409, "库存鱼 ID 不唯一，无法安全查看状态记录");
      const visibleSiteIds = visibleSiteIdsForAccount(req.auth?.account, state);
      if (!stockItem || !canAccessBioStockSite({ account: req.auth?.account, visibleSiteIds,
        stockSiteId: normalizeSiteId(findSubTank(state, stockItem.subTankId)?.group?.siteId ?? stockItem.siteId) })) {
        throw httpError(404, "库存鱼不存在或无权查看");
      }
      const records = stockStatusHistoryForResponse(row.status_history_records).map((record) => {
        if (canReadHealthHistory) return record;
        const { previousStatus: _previousStatus, status: _status, previousFeeding: _previousFeeding, feeding: _feeding, previousFeedingType: _previousFeedingType, feedingType: _feedingType, previousDiseaseNote: _previousDiseaseNote, diseaseNote: _diseaseNote, ...releaseRecord } = record;
        return releaseRecord;
      });
      sendJson(req, res, 200, { ok: true, stockItemId, offset, limit,
        total: Number(row.history_total ?? 0), records,
      }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, Number(error?.statusCode ?? 400), { ok: false,
        error: clientErrorText(error) || "状态记录加载失败", ...(error?.code ? { code: error.code } : {}),
      }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/bio-records" && req.method === "GET") {
    try {
      const stockItemId = String(url.searchParams.get("stockItemId") ?? "").trim();
      if (!stockItemId) throw new Error("缺少库存鱼编号");
      const { rows } = await pool.query(
        `WITH source AS MATERIALIZED (
           SELECT data
           FROM app_state
           WHERE id = $1
         ),
         target_stock AS MATERIALIZED (
           SELECT stock_item
           FROM source,
             LATERAL jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS stock_rows(stock_item)
           WHERE stock_item ->> 'id' = $2
         )
         SELECT
           data -> 'sites' AS sites,
           data -> 'tankGroups' AS tank_groups,
           (SELECT count(*)::int FROM target_stock) AS stock_item_count,
           (SELECT stock_item FROM target_stock LIMIT 1) AS stock_item,
           COALESCE((
             ${detachedHistory ? `SELECT jsonb_agg(record_item ORDER BY position)
             FROM (SELECT record AS record_item,position FROM app_bio_records WHERE state_id=$1) AS bio_rows` : `SELECT jsonb_agg(record_item)
             FROM jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb)) AS bio_rows(record_item)`}
             WHERE record_item ->> 'stockItemId' = $2
           ), '[]'::jsonb) AS bio_records
         FROM source`,
        [stateId, stockItemId]
      );
      const stockItemCount = Number(rows[0]?.stock_item_count ?? 0);
      if (stockItemCount > 1) {
        throw new BioRecordConflictError("库存鱼 ID 不唯一，无法安全查看", {
          code: "BIO_STOCK_ID_CONFLICT",
        });
      }
      const stockItem = rows[0]?.stock_item && typeof rows[0].stock_item === "object"
        ? rows[0].stock_item
        : null;
      const state = {
        sites: Array.isArray(rows[0]?.sites) ? rows[0].sites : [],
        tankGroups: Array.isArray(rows[0]?.tank_groups) ? rows[0].tank_groups : [],
        bioRecords: Array.isArray(rows[0]?.bio_records) ? rows[0].bio_records : [],
        stock: stockItem ? [stockItem] : [],
      };
      const visibleSiteIds = visibleSiteIdsForAccount(req.auth?.account, state);
      const stockSiteId = stockItem ? normalizeSiteId(
        findSubTank(state, stockItem.subTankId)?.group?.siteId ?? stockItem.siteId
      ) : "";
      const canAccessStock = stockItem && canAccessBioStockSite({
        account: req.auth?.account,
        visibleSiteIds,
        stockSiteId,
      });
      if (!stockItem || !canAccessStock) {
        sendJson(req, res, 404, { ok: false, error: "生物不存在或无权查看" });
        return;
      }
      assertUniqueBioRecordIds(state.bioRecords);
      const sanitizedTransfers = sanitizeTransferCollectionsForAuth(state, req.auth?.account, {
        stock: [stockItem],
        bioRecords: state.bioRecords,
      });
      sendJson(req, res, 200, {
        ok: true,
        bioRecords: sanitizedTransfers.bioRecords,
        stockItem: sanitizedTransfers.stock[0],
      });
    } catch (error) {
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        error: clientErrorText(error) || "养殖记录加载失败",
        ...(error?.code ? { code: error.code } : {}),
      });
    }
    return;
  }

  if (url.pathname === "/api/maintenance-records/public-visibility" && req.method === "POST") {
    let client;
    try {
      requireModulePermissionForAuth(req, "daily", "update");
      const body = JSON.parse(await readBody(req, 16 * 1024) || "{}");
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query(`SELECT data -> 'sites' AS sites, data -> 'personnel' AS personnel,
        data -> 'tankGroups' AS tank_groups, data -> 'stock' AS stock,
        data -> 'logs' AS logs, data -> 'bioRecords' AS bio_records
        FROM app_state WHERE id = $1 FOR UPDATE`, [stateId]);
      const row = rows[0];
      if (detachedHistory && row) row.bio_records = (await loadHistory(client, stateId, {})).bioRecords;
      if (!row) throw httpError(404, "系统状态不存在");
      const state = { sites: row.sites ?? [], personnel: row.personnel ?? [], tankGroups: row.tank_groups ?? [],
        stock: row.stock ?? [], logs: row.logs ?? [], bioRecords: row.bio_records ?? [] };
      refreshLockedMaintenanceMutationAuth(req, state);
      requireModulePermissionForAuth(req, "daily", "update");
      const plan = planMaintenancePublicVisibility(state, body);
      for (const siteId of plan.siteIds) requireVisibleSiteForAuth(req, state, siteId, "不能修改未授权场地的维护记录展示");
      // Return only visibility deltas; a synced log may also have copies on fish
      // that moved to other sites. Their content must not be returned here.
      const delta = { kind: plan.kind, recordId: plan.recordId, hidden: plan.hidden,
        ...(plan.changedLog ? { changedLog: { id: plan.changedLog.id, publicHidden: plan.hidden } } : {}),
        bioRecordUpdates: plan.bioRecordUpdates.map(record => ({ id: record.id, publicHidden: plan.hidden })) };
      if (plan.idempotent) {
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, idempotent: true, ...delta });
        return;
      }
      const operationLog = { id: uid("log"), time: new Date().toISOString(), operator: authenticatedOperator(req),
        module: "日常管理", action: "修改记录",
        detail: `${plan.hidden ? "小程序隐藏" : "恢复小程序展示"}${plan.kind === "daily" ? "养护日志" : "单鱼维护记录"}（${plan.recordId}）；展示状态：${plan.previousHidden ? "隐藏" : "显示"} → ${plan.hidden ? "隐藏" : "显示"}` };
      if (detachedHistory) {
        await replaceHistory(client, stateId, state.bioRecords, plan.bioRecords);
        await client.query("UPDATE app_state SET data=jsonb_set(data,'{logs}',$2::jsonb,true), updated_at=now() WHERE id=$1",
          [stateId, JSON.stringify(plan.logs)]);
      } else await client.query(`UPDATE app_state SET data = jsonb_set(jsonb_set(data, '{logs}', $2::jsonb, true),
        '{bioRecords}', $3::jsonb, true), updated_at = now() WHERE id = $1`,
        [stateId, JSON.stringify(plan.logs), JSON.stringify(plan.bioRecords)]);
      await client.query(`UPDATE app_state SET data = jsonb_set(data, '{operationLogs}', (
        SELECT COALESCE(json_agg(entries.entry ORDER BY entries.position), '[]'::json)::jsonb FROM (
          SELECT $2::jsonb AS entry, 0::bigint AS position UNION ALL
          SELECT operation_row.operation_item, operation_row.ordinality FROM jsonb_array_elements(COALESCE(data -> 'operationLogs', '[]'::jsonb))
            WITH ORDINALITY AS operation_row(operation_item, ordinality) WHERE operation_row.ordinality <= $3
        ) AS entries), true), updated_at = now() WHERE id = $1`, [stateId, JSON.stringify(operationLog), Math.max(0, MAX_OPERATION_LOGS - 1)]);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, ...delta, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 400, { ok: false, error: clientErrorText(error) || "小程序展示状态保存失败", ...(error.code ? { code: error.code } : {}) });
    } finally { client?.release(); }
    return;
  }

  if (url.pathname === "/api/bio-records/save" && req.method === "POST") {
    let client;
    try {
      const rawBody = JSON.parse(await readBody(req, 2 * 1024 * 1024) || "{}");
      const action = String(rawBody?.action ?? "").trim();
      for (const requiredAction of bioRecordRequiredActions(action, { includesRecord: Boolean(rawBody?.record) })) {
        requireModulePermissionForAuth(req, "daily", requiredAction);
      }

      const body = {
        ...rawBody,
        ...(rawBody?.record ? { record: await externalizeDataUrls(rawBody.record) } : {}),
      };
      const stockItemId = String(body?.stockItemId ?? "").trim();
      if (!stockItemId) throw new Error("缺少库存鱼编号");
      const targetRecordId = String(
        action === "create" || action === "saveDetails"
          ? body?.record?.id ?? ""
          : body?.recordId ?? ""
      ).trim();

      client = await pool.connect();
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const { rows } = await client.query(
        `SELECT
           parts.sites, parts."tankGroups" AS tank_groups, parts.personnel,
           order_target.matching_orders AS orders,
           CASE WHEN $5::boolean AND order_target.matching_orders IS NOT NULL THEN parts.notifications END AS notifications,
           stock_target.stock_item_count, stock_target.stock_item, stock_target.stock_index,
           (SELECT product_item
              FROM jsonb_array_elements(COALESCE(parts.products, '[]'::jsonb)) AS products(product_item)
              WHERE product_item ->> 'id' = stock_target.stock_item ->> 'productId'
              LIMIT 1) AS stock_product,
           record_target.bio_records, record_target.bio_index,
           (order_target.matching_orders IS NOT NULL) AS stock_price_protected,
           ($4::boolean AND (
             COALESCE(order_target.completed, false) OR EXISTS (
               SELECT 1
               FROM jsonb_array_elements(COALESCE(parts.shipments, '[]'::jsonb)) AS shipments(shipment_item)
               WHERE COALESCE(shipment_item ->> 'status', '') <> 'preparing'
                 AND EXISTS (
                   SELECT 1
                   FROM jsonb_array_elements_text(COALESCE(shipment_item -> 'itemStockIds', '[]'::jsonb)) AS shipment_stock(stock_id)
                   WHERE btrim(shipment_stock.stock_id) = $2
                 )
             )
           )) AS stock_is_out
         FROM app_state
         CROSS JOIN LATERAL jsonb_to_record(data) AS parts(
           sites jsonb, "tankGroups" jsonb, personnel jsonb, orders jsonb, notifications jsonb,
           stock jsonb, products jsonb, "bioRecords" jsonb, shipments jsonb)
         CROSS JOIN LATERAL (
           SELECT count(*)::int AS stock_item_count, (min(ordinality) - 1)::int AS stock_index,
             (jsonb_agg(stock_item ORDER BY ordinality) -> 0) AS stock_item
           FROM jsonb_array_elements(COALESCE(parts.stock, '[]'::jsonb))
             WITH ORDINALITY AS stock_row(stock_item, ordinality)
           WHERE btrim(COALESCE(stock_item ->> 'id', '')) = $2
         ) AS stock_target
         CROSS JOIN LATERAL (
           SELECT COALESCE(jsonb_agg(record_item ORDER BY ordinality), '[]'::jsonb) AS bio_records,
             ${detachedHistory ? `min(ordinality) AS bio_index
           FROM (SELECT record AS record_item, position AS ordinality FROM app_bio_records WHERE state_id=$1) AS record_row` : `(min(ordinality) - 1)::int AS bio_index
           FROM jsonb_array_elements(COALESCE(parts."bioRecords", '[]'::jsonb))
             WITH ORDINALITY AS record_row(record_item, ordinality)`}
           WHERE $3 <> '' AND btrim(COALESCE(record_item ->> 'id', '')) = $3
         ) AS record_target
         CROSS JOIN LATERAL (
           SELECT jsonb_agg(order_item ORDER BY ordinality) AS matching_orders,
             bool_or(order_item ->> 'status' = 'completed') AS completed
           FROM jsonb_array_elements(COALESCE(parts.orders, '[]'::jsonb))
             WITH ORDINALITY AS order_rows(order_item, ordinality)
           WHERE $4::boolean AND COALESCE(order_item ->> 'status', '') <> 'cancelled'
             AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(COALESCE(order_item -> 'items', '[]'::jsonb)) AS lines(line)
               WHERE btrim(COALESCE(line ->> 'stockItemId', '')) = $2
                 AND btrim(COALESCE(line ->> 'inventoryRemovedAt', '')) = ''
             )
         ) AS order_target
         WHERE id = $1`,
        [stateId, stockItemId, targetRecordId, ["create", "saveDetails"].includes(action), action === "saveDetails"]
      );
      const stockItemCount = Number(rows[0]?.stock_item_count ?? 0);
      if (stockItemCount > 1) {
        throw new BioRecordConflictError("库存鱼 ID 不唯一，无法安全处理", {
          code: "BIO_STOCK_ID_CONFLICT",
        });
      }
      const projectedStockItem = rows[0]?.stock_item && typeof rows[0].stock_item === "object"
        ? rows[0].stock_item
        : null;
      const state = {
        sites: Array.isArray(rows[0]?.sites) ? rows[0].sites : [],
        tankGroups: Array.isArray(rows[0]?.tank_groups) ? rows[0].tank_groups : [],
        stock: projectedStockItem ? [projectedStockItem] : [],
        bioRecords: Array.isArray(rows[0]?.bio_records) ? rows[0].bio_records : [],
        personnel: Array.isArray(rows[0]?.personnel) ? rows[0].personnel : [],
        orders: Array.isArray(rows[0]?.orders) ? rows[0].orders : [],
        notifications: Array.isArray(rows[0]?.notifications) ? rows[0].notifications : [],
        products: rows[0]?.stock_product ? [rows[0].stock_product] : [],
      };
      refreshLockedMutationAuth(req, state, { code: "BIO_ACCOUNT_CHANGED" });
      for (const requiredAction of bioRecordRequiredActions(action, { includesRecord: Boolean(body?.record) })) {
        requireModulePermissionForAuth(req, "daily", requiredAction);
      }
      const storedStockItem = findUniqueBioStockItem(state.stock, stockItemId);
      const visibleSiteIds = visibleSiteIdsForAccount(req.auth?.account, state);
      const storedStockSiteId = storedStockItem ? normalizeSiteId(
        findSubTank(state, storedStockItem.subTankId)?.group?.siteId ?? storedStockItem.siteId
      ) : "";
      const canAccessStock = storedStockItem && canAccessBioStockSite({
        account: req.auth?.account,
        visibleSiteIds,
        stockSiteId: storedStockSiteId,
      });
      if (!storedStockItem || !canAccessStock) {
        const error = new Error("生物不存在或无权操作");
        error.statusCode = 404;
        throw error;
      }
      const authoritativeSiteId = normalizeSiteId(
        findSubTank(state, storedStockItem.subTankId)?.group?.siteId ?? storedStockItem.siteId
      );
      const stockItem = { ...storedStockItem, siteId: authoritativeSiteId };
      const plan = planBioRecordSave({
        action,
        stockItem,
        product: rows[0]?.stock_product ?? {},
        pricingProtected: Boolean(storedStockItem.sold || storedStockItem.lost || storedStockItem.status === "sold" || rows[0]?.stock_is_out || rows[0]?.stock_price_protected),
        records: state.bioRecords,
        record: body?.record,
        recordId: body?.recordId,
        expectedRecord: body?.expectedRecord,
        details: body?.details,
        expectedDetails: body?.expectedDetails,
        operator: authenticatedOperator(req),
        now: nowDatetimeInChina(),
      });

      if (action === "saveDetails" && ["healthStatus", "feeding", "feedingType", "diseaseNote"].some(key => Object.hasOwn(body?.details ?? {}, key)) && body.expectedSubTankId === undefined && !plan.idempotent) {
        throw httpError(409, "缺少当前缸位，请重新选择鱼只后修改状态", "BIO_STOCK_LOCATION_CHANGED");
      }
      if (["create", "saveDetails"].includes(action) && !plan.idempotent &&
          body.expectedOffTankTreatmentRevision !== undefined &&
          body.expectedOffTankTreatmentRevision !== (storedStockItem.offTankTreatmentRevision ?? "")) {
        throw httpError(409, "这条鱼已进桶、换桶或回缸，请刷新并核对当前位置后重试", "OFF_TANK_STALE");
      }
      if (["create", "saveDetails"].includes(action) && body.expectedSubTankId !== undefined && !plan.idempotent) {
        const expectedSubTankId = String(body.expectedSubTankId ?? "").trim();
        if (!expectedSubTankId || isStockInTransfer(storedStockItem) || String(storedStockItem.subTankId ?? "") !== expectedSubTankId) {
          const error = new Error("这条鱼的缸位已变化，请重新选缸后记录");
          error.statusCode = 409; error.code = "BIO_STOCK_LOCATION_CHANGED"; throw error;
        }
      }

      if (["create", "saveDetails"].includes(action) && !plan.idempotent &&
          (storedStockItem.lost || Boolean(rows[0]?.stock_is_out))) {
        throw new Error("已损耗或已发货的鱼不能新增记录或修改信息");
      }

      if (plan.idempotent) {
        await client.query("COMMIT");
        sendJson(req, res, 200, {
          ok: true,
          idempotent: true,
          ...(action === "saveDetails" ? { stockItem: plan.stockItem } : {}),
          ...(plan.record ? { bioRecord: plan.record } : {}),
        });
        return;
      }

      const operationParts = [];
      if (plan.changedKeys.includes("stock")) operationParts.push("修改鱼的信息");
      if (action === "create" || (action === "saveDetails" && plan.record)) operationParts.push("新增观察/治疗记录");
      if (action === "updateTime") operationParts.push("修改观察/治疗记录时间");
      if (action === "delete") operationParts.push("删除观察/治疗记录");
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator: authenticatedOperator(req),
        module: "日常管理",
        action: action === "delete" ? "删除记录" : action === "create" ? "添加记录" : "修改记录",
        detail: `${operationParts.join("并")}（库存鱼 ${stockItemId}${plan.record?.date ? `，${plan.record.date}` : ""}）`,
      };
      // All positions below were read under the same row lock. Build a patch
      // containing only the changed arrays and rewrite the state document once.
      const updateValues = [stateId, JSON.stringify(operationLog), Math.max(0, MAX_OPERATION_LOGS - 1)];
      const bindValue = value => {
        updateValues.push(value);
        return `$${updateValues.length}`;
      };
      const fields = ['"operationLogs" jsonb'];
      const changes = [];
      if (plan.changedKeys.includes("stock")) {
        const stockIndex = bindValue(rows[0].stock_index);
        const stockItemParam = bindValue(JSON.stringify(plan.stockItem));
        fields.push("stock jsonb");
        changes.push(`'stock', jsonb_set(parts.stock, ARRAY[${stockIndex}::int::text], ${stockItemParam}::jsonb, false)`);
      }
      if (plan.changedKeys.includes("bioRecords") && detachedHistory) {
        const position = Number(rows[0].bio_index);
        if (action === "delete") await deleteHistory(client, stateId, position);
        else if (action === "updateTime") await updateHistory(client, stateId, position, plan.record);
        else await appendHistory(client, stateId, [plan.record]);
      } else if (plan.changedKeys.includes("bioRecords")) {
        fields.push('"bioRecords" jsonb');
        const records = appendBioRecordsMutationSql({
          action, recordIndex: rows[0].bio_index, record: plan.record, bindValue,
        });
        changes.push(`'bioRecords', ${records}`);
      }
      const history = stockStatusChanges({
        before: [stockItem], after: plan.changedKeys.includes("stock") ? [plan.stockItem] : [],
        account: req.auth.account, source: "bio_details", changedAt: operationLog.time,
      });
      if (history.length) {
        fields.push('"stockStatusHistory" jsonb');
        changes.push(`'stockStatusHistory', COALESCE(parts."stockStatusHistory", '[]'::jsonb) || ${bindValue(JSON.stringify(history))}::jsonb`);
      }
      const conditionNotices = soldFishConditionNotifications({ state, before: [stockItem],
        after: plan.changedKeys.includes("stock") ? [plan.stockItem] : [], account: req.auth.account,
        eventId: operationLog.id, changedAt: operationLog.time });
      if (conditionNotices.added.length) changes.push(`'notifications', ${bindValue(JSON.stringify(conditionNotices.notifications))}::jsonb`);
      await client.query(
        `UPDATE app_state SET data = data || (
           SELECT jsonb_build_object(
             ${changes.length ? changes.join(", ") + "," : ""}
             'operationLogs', jsonb_build_array($2::jsonb) || (
               SELECT COALESCE(jsonb_agg(entry ORDER BY position), '[]'::jsonb)
               FROM jsonb_array_elements(COALESCE(parts."operationLogs", '[]'::jsonb))
                 WITH ORDINALITY AS prior(entry, position) WHERE position <= $3
             )
           ) FROM jsonb_to_record(data) AS parts(${fields.join(", ")})
         ), updated_at = now() WHERE id = $1`,
        updateValues
      );
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        ...(plan.changedKeys.includes("stock") ? { stockItem: plan.stockItem } : {}),
        ...(plan.record ? { bioRecord: plan.record } : {}),
        ...(plan.deletedRecordId ? { deletedRecordId: plan.deletedRecordId } : {}),
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      const databaseError = /^[0-9A-Z]{5}$/.test(String(error?.code ?? ""));
      if (databaseError) console.error("Failed to save bio record:", diagnosticCode(error));
      const status = Number(error?.statusCode ?? (error instanceof BioRecordConflictError ? 409 : databaseError ? 500 : 400));
      sendJson(req, res, status, {
        ok: false,
        error: databaseError ? "记录保存失败，请稍后重试" : (clientErrorText(error) || "生物记录保存失败"),
        ...(!databaseError && error?.code ? { code: error.code } : {}),
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/state" && req.method === "POST") {
    sendJson(req, res, 410, {
      ok: false,
      error: "Full state save is disabled. Use dedicated save endpoints or /api/state/patch.",
    });
    return;
  }

  if (url.pathname === "/api/customers/create" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedMutationAuth(req, state);
      requireModulePermissionForAuth(req, "customers", "create");
      const customer = normalizeCustomerInput(body.customer ?? body);
      const customers = Array.isArray(state.customers) ? state.customers : [];
      const customerSources = Array.isArray(state.customerSources) ? state.customerSources : [];
      if (customers.some((item) => String(item?.id ?? "") === customer.id)) {
        throw new Error("客户已存在，请刷新后重试");
      }
      const nextCustomers = [...customers, customer];
      await bindCreatedCustomers(client, stateId, state, [customer], req.auth.account);
      const nextCustomerSources = customer.source && !customerSources.includes(customer.source)
        ? [...customerSources, customer.source]
        : customerSources;
      const operationLog = createOperationLog(req, "客户管理", "添加记录", `新增客户「${customer.name}」`);
      const nextState = {
        ...state,
        customers: nextCustomers,
        customerSources: nextCustomerSources,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query(
        `INSERT INTO app_state (id, data, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (id)
         DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [stateId, JSON.stringify(nextState)]
      );
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        customer,
        customers: nextCustomers,
        customerSources: nextCustomerSources,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 400, { ok: false, error: clientErrorText(error) || "新增客户失败" });
    } finally {
      client?.release();
    }
    return;
  }

  if (await handleTreatmentBucketsApi(req, res, url)) return;
  if (await handleOffTankTreatmentApi(req, res, url)) return;
  if (await handlePurchaseBatchApi(req, res, url)) return;
  if (await handleBatchReceivingApi(req, res, url)) return;
  if (await handleTankGroupLegacyHistoryApi(req, res, url)) return;
  if (await stockLossService.handleReason(req, res, url)) return;
  if (await handleMobileMaintenanceHistoryApi(req, res, url)) return;
  if (await handleMaintenanceWorkbenchApi(req, res, url)) return;
  if (await handleOrderCareApi(req, res, url)) return;
  if (await handleOrderFollowupApi(req, res, url)) return;
  if (await handlePaymentProofApi(req, res, url)) return;
  if (["/api/orders/credit-sale/request", "/api/orders/credit-sale/confirm"].includes(url.pathname) && req.method === "POST") {
    sendJson(req, res, 409, { ok: false, code: "CREDIT_SALE_APPROVAL_RETIRED", error: "赊销审批已停用：所有订单可直接发货，无凭证或未覆盖的金额自动登记赊销；付款凭证由财务核验。" });
    return;
  }

  if (url.pathname === "/api/orders/credit-sale/request" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const orderId = String(body.orderId ?? "").trim();
      const requestedUsernames = [...new Set((Array.isArray(body.recipientUsernames) ? body.recipientUsernames : [])
        .map((username) => String(username ?? "").trim())
        .filter(Boolean))];
      const requestedOutstandingAmount = Number(body.outstandingAmount ?? 0);
      if (!orderId) throw new Error("缺少订单信息，请刷新后重试");
      if (!Number.isFinite(requestedOutstandingAmount) || requestedOutstandingAmount <= 0) {
        throw new Error("赊销审批金额无效，请重新发起发货检查");
      }
      requireOrderPermissionForAuth(req, "update");

      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      const { order: currentOrder, orders } = resolveAuthorizedLockedOrderTarget(req, state, orderId);
      if (["completed", "cancelled"].includes(String(currentOrder.status ?? ""))) {
        throw new Error("该订单当前状态不能申请赊销审批");
      }

      const currentGate = shipmentPaymentGateForOrder(currentOrder, state.shipments);
      const requiredOutstandingAmount = Number(Math.max(
        Number(currentGate.outstandingAmount ?? 0),
        requestedOutstandingAmount
      ).toFixed(2));
      const existingApprovedAmount = currentOrder.creditSaleApproval?.confirmedAt && currentOrder.creditSaleApproval?.confirmedBy
        ? Math.max(0, Number(currentOrder.creditSaleApproval.amount ?? 0))
        : 0;
      if (
        ["platform_exempt", "offline_credit"].includes(currentGate.status) ||
        existingApprovedAmount + 0.005 >= requiredOutstandingAmount
      ) {
        await client.query("COMMIT");
        const visibleState = siteVisibilityFilteredState(state, req.auth?.account);
        sendJson(req, res, 200, { ok: true, alreadyAllowed: true, order: currentOrder, orders: visibleState.orders });
        return;
      }
      const approvalGate = {
        ...currentGate,
        status: "confirmation_required",
        canShip: false,
        outstandingAmount: requiredOutstandingAmount,
      };

      const operator = authenticatedOperator(req);
      if (isCreditSaleOrderOwner(state.personnel, currentOrder, operator)) {
        const approved = approveCreditSaleInState(req, state, currentOrder, approvalGate, { autoApproved: true });
        await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
          stateId,
          JSON.stringify(approved.nextState),
        ]);
        await client.query("COMMIT");
        const visibleNextState = siteVisibilityFilteredState(approved.nextState, req.auth?.account);
        sendJson(req, res, 200, {
          ok: true,
          autoApproved: true,
          creditSaleRequestId: approved.creditSaleRequestId,
          outstandingAmount: requiredOutstandingAmount,
          order: approved.nextOrder,
          orders: visibleNextState.orders,
          operationLog: approved.operationLog,
          message: "你是订单负责人，本次赊销申请已自动通过，可以继续发货",
        });
        return;
      }

      if (requestedUsernames.length === 0) throw new Error("请至少选择一位管理员或订单负责人");
      const eligibleApprovers = creditSaleEligibleApprovers(state.personnel, currentOrder);
      const eligibleByUsername = new Map(eligibleApprovers.map((recipient) => [recipient.username, recipient]));
      const invalidUsernames = requestedUsernames.filter((username) => !eligibleByUsername.has(username));
      if (invalidUsernames.length > 0) {
        throw new Error("所选审批人已离职、账号无效，或不再是管理员/订单负责人，请刷新后重选");
      }
      const recipients = requestedUsernames.map((username) => eligibleByUsername.get(username));
      const ensured = ensureOrderCreditSaleNotifications(state, currentOrder, approvalGate, operator, recipients);
      const recipientNames = recipients.map((recipient) => recipient.name || recipient.username);
      const operationLog = ensured.changed
        ? createOperationLog(
            req,
            "订单管理",
            "申请赊销",
            `订单「${currentOrder.orderNo}」申请赊销 ¥${requiredOutstandingAmount.toFixed(2)}，审批人：${recipientNames.join("、")}`
          )
        : null;
      if (ensured.changed) {
        const nextState = {
          ...state,
          notifications: ensured.notifications,
          operationLogs: pushOperationLog(state.operationLogs, operationLog),
        };
        await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
          stateId,
          JSON.stringify(nextState),
        ]);
      }
      await client.query("COMMIT");
      sendJson(req, res, 200, {
        ok: true,
        changed: ensured.changed,
        creditSaleRequestId: ensured.creditSaleRequestId,
        recipients,
        outstandingAmount: requiredOutstandingAmount,
        operationLog,
        message: ensured.changed
          ? `已向 ${recipientNames.join("、")} 发送赊销审批`
          : `赊销审批已发送给 ${recipientNames.join("、")}，无需重复提交`,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "发起赊销审批失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/credit-sale/confirm" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const orderId = String(body.orderId ?? "").trim();
      const note = String(body.note ?? "").trim().slice(0, 500);
      if (!orderId) throw new Error("缺少订单信息，请刷新后重试");

      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      const { order: currentOrder, orders } = resolveAuthorizedLockedOrderTarget(req, state, orderId);
      if (["completed", "cancelled"].includes(String(currentOrder.status ?? ""))) {
        throw new Error("该订单当前状态不能确认赊销");
      }

      const operator = authenticatedOperator(req);
      if (!canApproveCreditSale(state.personnel, currentOrder, operator)) {
        throw new Error("只有管理员或该订单的负责人可以审批赊销");
      }

      const gate = shipmentPaymentGateForOrder(currentOrder, state.shipments);
      const notifications = currentStationNotifications(state);
      if (gate.status === "platform_exempt" || gate.status === "offline_credit") {
        const resolvedNotifications = resolveShipmentGateNotifications(
          notifications,
          orderId,
          gate,
          operator
        );
        const nextState = resolvedNotifications !== notifications
          ? { ...state, notifications: resolvedNotifications }
          : state;
        if (resolvedNotifications !== notifications) {
          await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
            stateId,
            JSON.stringify(nextState),
          ]);
        }
        await client.query("COMMIT");
        const visibleNextState = siteVisibilityFilteredState(nextState, req.auth?.account);
        sendJson(req, res, 200, {
          ok: true,
          alreadyAllowed: true,
          allowance: gate.status,
          order: currentOrder,
          orders: visibleNextState.orders,
          ...stationNotificationPayloadForAuth(nextState, req, 500),
        });
        return;
      }

      const pendingNotification = notifications
        .filter((notification) =>
          notification?.type === "credit_sale_confirmation" &&
          notification?.status === "pending" &&
          String(notification?.orderId ?? "") === orderId &&
          String(notification?.recipientUsername ?? "") === operator
        )
        .sort((left, right) => Number(right?.requiredOutstandingAmount ?? 0) - Number(left?.requiredOutstandingAmount ?? 0))[0];

      if (gate.status === "verified") {
        const resolved = resolveCreditSaleNotifications(
          notifications,
          orderId,
          "finance_verified",
          operator,
          new Date().toISOString()
        );
        const nextState = resolved.changed ? { ...state, notifications: resolved.notifications } : state;
        if (resolved.changed) {
          await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
            stateId,
            JSON.stringify(nextState),
          ]);
        }
        await client.query("COMMIT");
        const visibleNextState = siteVisibilityFilteredState(nextState, req.auth?.account);
        sendJson(req, res, 200, {
          ok: true,
          alreadyVerified: true,
          order: currentOrder,
          orders: visibleNextState.orders,
          ...stationNotificationPayloadForAuth(nextState, req, 500),
        });
        return;
      }
      if (!pendingNotification) throw new Error("你不在本次赊销审批人名单中，或该申请已被其他审批人处理");

      const approved = approveCreditSaleInState(req, state, currentOrder, gate, { pendingNotification, note });
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
        stateId,
        JSON.stringify(approved.nextState),
      ]);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(approved.nextState, req.auth?.account);
      sendJson(req, res, 200, {
        ok: true,
        order: approved.nextOrder,
        orders: visibleNextState.orders,
        ...stationNotificationPayloadForAuth(approved.nextState, req, 500),
        operationLog: approved.operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "确认赊销失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/acquisition-tag" && req.method === "POST") {
    sendJson(req, res, 410, { ok: false, code: "ACQUISITION_TAG_RETIRED", error: "获新订单已改为新客提成审批，请由订单负责人提交申请，再由管理员审批" });
    return;
  }

  if (url.pathname === "/api/orders/wholesale-tag" && req.method === "POST") {
    let client;
    let currentOrder = null;
    try {
      const body = JSON.parse(await readBody(req, 16 * 1024));
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
                data -> 'customers' AS customers, data -> 'shipments' AS shipments,
                data -> 'commissionLedgerV1' AS "commissionLedgerV1",
                data -> 'orders' AS orders, data -> 'operationLogs' AS "operationLogs"
         FROM app_state WHERE id = $1 FOR UPDATE`, [stateId]
      );
      const state = rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      if (!orderPermissionAllowedForAccount(req.auth.account, "update")) {
        throw httpError(403, "当前账号没有订单模块的修改权限", "ORDER_UPDATE_FORBIDDEN");
      }
      const target = resolveAuthorizedLockedOrderTarget(req, state, body?.orderId);
      currentOrder = target.order;
      assertOrderBusinessMutationOwner(state, currentOrder, req.auth.account);
      const result = planOrderWholesaleTag(currentOrder, body, req.auth.account);
      if (result.unchanged) {
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, unchanged: true, order: currentOrder });
        return;
      }
      const nextOrder = result.order;
      const nextOrders = target.orders.map((order) => order === currentOrder ? nextOrder : order);
      const operationLog = createOperationLog(req, "订单管理", nextOrder.isWholesaleOrder ? "标记批发订单" : "取消批发标记",
        `订单「${nextOrder.orderNo || nextOrder.id}」${nextOrder.isWholesaleOrder ? "标记为批发订单" : "取消批发订单标记"}`);
      // Journal the change in this transaction, even at a month boundary. Do
      // not normalize any order fields, inventory or payments when tagging.
      const journal = await commissionJournalForOrders(client, state, { ...state, orders: nextOrders });
      await client.query(
        `UPDATE app_state SET data = jsonb_set(jsonb_set(jsonb_set(data, '{orders}', $2::jsonb, true),
           '{operationLogs}', $3::jsonb, true), '{commissionLedgerV1}', $4::jsonb, true), updated_at = now() WHERE id = $1`,
        [stateId, JSON.stringify(nextOrders), JSON.stringify(pushOperationLog(state.operationLogs, operationLog)), JSON.stringify(journal)]
      );
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, order: nextOrder, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "批发订单标记保存失败",
        ...(error?.statusCode === 409 && currentOrder ? { order: currentOrder } : {}),
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/new-customer/evidence" && req.method === "POST") {
    let releaseSlot = null, client = null, createdPath = "", record = null, commitAttempted = false;
    try {
      const orderId = String(url.searchParams.get("orderId") || "").trim();
      const preflight = (await pool.query(NEW_CUSTOMER_EVIDENCE_SELECT, [stateId])).rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, preflight);
      const before = resolveAuthorizedLockedOrderTarget(req, preflight, orderId);
      assertCanUploadNewCustomerEvidence(preflight, before.order, req.auth.account,
        await miniMemberships.newCustomerMembership(pool, before.order));
      if (!personnelDataKeyring) throw Object.assign(new Error("凭证安全存储暂不可用，请联系管理员"), { statusCode: 503 });
      const mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) throw Object.assign(new Error("仅支持 JPG、PNG、WebP 图片"), { statusCode: 415 });
      if (Number(req.headers["content-length"] || 0) > NEW_CUSTOMER_EVIDENCE_MAX_BYTES) throw Object.assign(new Error("每张凭证图片不能超过 10 MB"), { statusCode: 413 });
      const originalName = newCustomerEvidenceFilename(req.headers["x-file-name"]);
      checkNewCustomerEvidenceQuota(preflight.newCustomerEvidenceAttachments, req.auth.account.id, orderId, 0);
      releaseSlot = await newCustomerEvidenceLimiter.acquire();
      const image = await normalizeNewCustomerEvidenceImage(await readRawBody(req, NEW_CUSTOMER_EVIDENCE_MAX_BYTES), mime, { ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH });
      client = await pool.connect();
      await client.query("BEGIN");
      const state = (await client.query(`${NEW_CUSTOMER_EVIDENCE_SELECT} FOR UPDATE`, [stateId])).rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const target = resolveAuthorizedLockedOrderTarget(req, state, orderId);
      assertCanUploadNewCustomerEvidence(state, target.order, req.auth.account,
        await miniMemberships.newCustomerMembership(client, target.order));
      const registry = Array.isArray(state.newCustomerEvidenceAttachments) ? state.newCustomerEvidenceAttachments : [];
      checkNewCustomerEvidenceQuota(registry, req.auth.account.id, orderId, image.length);
      record = { id: newCustomerEvidenceId(), orderId, uploaderPersonnelId: req.auth.account.id, uploaderUsername: req.auth.account.username,
        originalName, mime: "image/jpeg", size: image.length, createdAt: new Date().toISOString(), boundRequestIds: [] };
      createdPath = newCustomerEvidencePath(uploadDir, record.id);
      await mkdir(join(uploadDir, NEW_CUSTOMER_EVIDENCE_DIRECTORY), { recursive: true, mode: 0o700 });
      const handle = await open(createdPath, "wx", 0o600);
      try { await handle.writeFile(encryptNewCustomerEvidence(image, record, personnelDataKeyring)); await handle.sync(); } finally { await handle.close(); }
      await client.query("UPDATE app_state SET data = jsonb_set(data, '{newCustomerEvidenceAttachments}', $2::jsonb, true), updated_at = now() WHERE id = $1", [stateId, JSON.stringify([...registry, record])]);
      commitAttempted = true;
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, attachment: newCustomerEvidenceMetadata(record) }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      if (createdPath) {
        // COMMIT acknowledgement may be lost. Never delete a possibly committed proof.
        let knownAbsent = !commitAttempted;
        if (commitAttempted) {
          try {
            const { rows } = await pool.query(`SELECT data -> 'newCustomerEvidenceAttachments' AS "newCustomerEvidenceAttachments" FROM app_state WHERE id = $1`, [stateId]);
            knownAbsent = !Array.isArray(rows[0]?.newCustomerEvidenceAttachments) || !rows[0].newCustomerEvidenceAttachments.some((item) => item?.id === record.id);
          } catch { /* A private orphan is reconciled after 24h when storage is available. */ }
        }
        if (knownAbsent) await rm(createdPath, { force: true }).catch(() => undefined);
      }
      const status = error.statusCode || 500;
      sendJson(req, res, status, { ok: false, code: error.code, error: status >= 500 ? "凭证上传暂不可用，请稍后重试" : clientErrorText(error) }, { "Cache-Control": "no-store, private" });
    } finally { client?.release(); releaseSlot?.(); }
    return;
  }

  if (url.pathname.startsWith("/api/orders/new-customer/evidence/") && ["GET", "DELETE"].includes(req.method)) {
    let client = null, fileToDelete = "";
    try {
      const id = url.pathname.slice("/api/orders/new-customer/evidence/".length);
      const deleting = req.method === "DELETE";
      if (deleting) { client = await pool.connect(); await client.query("BEGIN"); }
      const state = (await (client || pool).query(`${NEW_CUSTOMER_EVIDENCE_SELECT}${deleting ? " FOR UPDATE" : ""}`, [stateId])).rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const record = resolveNewCustomerEvidence(state.newCustomerEvidenceAttachments, id);
      const { order } = resolveAuthorizedLockedOrderTarget(req, state, record.orderId);
      const own = record.uploaderPersonnelId === req.auth.account.id && record.uploaderUsername === req.auth.account.username;
      if (deleting ? !own : evidenceIsBound(record) ? !canViewNewCustomerEvidence(state, order, req.auth.account, record) : !own) {
        throw Object.assign(new Error("无权查看或修改此凭证"), { statusCode: 403, code: "NEW_CUSTOMER_EVIDENCE_FORBIDDEN" });
      }
      if (deleting) {
        if (evidenceIsBound(record)) throw Object.assign(new Error("已提交的凭证不能删除或替换"), { statusCode: 409, code: "NEW_CUSTOMER_EVIDENCE_IMMUTABLE" });
        await client.query("UPDATE app_state SET data = jsonb_set(data, '{newCustomerEvidenceAttachments}', $2::jsonb, true), updated_at = now() WHERE id = $1",
          [stateId, JSON.stringify(state.newCustomerEvidenceAttachments.filter((item) => item.id !== id))]);
        fileToDelete = newCustomerEvidencePath(uploadDir, id);
        await client.query("COMMIT");
        await rm(fileToDelete, { force: true }).catch(() => undefined);
        sendJson(req, res, 200, { ok: true }, { "Cache-Control": "no-store, private" });
      } else {
        if (evidenceIsExpired(record)) throw Object.assign(new Error("凭证草稿已过期，请重新上传"), { statusCode: 410 });
        const image = await readNewCustomerEvidence(record);
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": image.length, "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline; filename=\"evidence.jpg\"", "Cross-Origin-Resource-Policy": "same-origin" });
        res.end(image);
      }
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      const status = error.statusCode || 500;
      sendJson(req, res, status, { ok: false, code: error.code, error: status >= 500 ? "凭证暂不可用，请稍后重试" : clientErrorText(error) }, { "Cache-Control": "no-store, private" });
    } finally { client?.release(); }
    return;
  }

  if (url.pathname === "/api/orders/new-customer/linked-detail" && req.method === "GET") {
    try {
      const { rows } = await pool.query(
        `SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
                data -> 'orders' AS orders, data -> 'customers' AS customers,
                data -> 'products' AS products, data -> 'species' AS species, data -> 'shipments' AS shipments
         FROM app_state WHERE id = $1`, [stateId]
      );
      const state = rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const detail = buildNewCustomerLinkedDetail(state, {
        orderId: url.searchParams.get("orderId"), targetOrderId: url.searchParams.get("targetOrderId"),
        kind: url.searchParams.get("kind"), visibleSiteIds: visibleSiteIdsForAccount(req.auth.account, state),
      }, orderSettlementFees);
      sendJson(req, res, 200, detail, { "Cache-Control": "no-store, private" });
    } catch (error) {
      const statusCode = Number(error?.statusCode ?? 500);
      if (statusCode >= 500) console.error("Failed to load new customer linked detail:", diagnosticCode(error));
      sendJson(req, res, statusCode, { ok: false, error: statusCode >= 500 ? "关联资料加载失败，请重试" : clientErrorText(error),
        ...(error?.code ? { code: error.code } : {}) }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/orders/new-customer/customers" && req.method === "GET") {
    try {
      const state = (await pool.query(NEW_CUSTOMER_EVIDENCE_SELECT, [stateId])).rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const { order } = resolveAuthorizedLockedOrderTarget(req, state, url.searchParams.get("orderId"));
      requireNewCustomerManagement(req, state, order);
      const q = String(url.searchParams.get("q") ?? "").trim().toLowerCase();
      if (q.length > 100) throw httpError(400, "搜索内容过长");
      const customers = (Array.isArray(state.customers) ? state.customers : []).filter((customer) => customer?.id && String(customer.name ?? "").trim())
        .map(safeNewCustomerRecord).filter((customer) => !q || [customer.name, customer.phone, customer.wechat, customer.douyin].some((value) => value.toLowerCase().includes(q)))
        .sort((a, b) => a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id));
      sendJson(req, res, 200, { ok: true, customers: customers.slice(0, 30), hasMore: customers.length > 30 }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, error.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error) }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/orders/new-customer/customer" && req.method === "POST") {
    let client;
    let currentOrder = null;
    try {
      const body = JSON.parse(await readBody(req, 16 * 1024));
      const hasCustomer = Object.prototype.hasOwnProperty.call(body, "customer");
      const hasId = Object.prototype.hasOwnProperty.call(body, "customerId");
      if (hasCustomer === hasId || typeof body.expectedCustomerId !== "string" || !Number.isSafeInteger(body.expectedApprovalVersion)) {
        throw httpError(400, "请提供当前客户及申请版本，并选择已有客户或新建客户（不可同时提供）", "NEW_CUSTOMER_CUSTOMER_INPUT_INVALID");
      }
      client = await pool.connect();
      await client.query("BEGIN");
      const state = (await client.query(`SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
        data -> 'orders' AS orders, data -> 'customers' AS customers, data -> 'customerSources' AS "customerSources",
        data -> 'operationLogs' AS "operationLogs" FROM app_state WHERE id = $1 FOR UPDATE`, [stateId])).rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const target = resolveAuthorizedLockedOrderTarget(req, state, body.orderId);
      currentOrder = target.order;
      requireNewCustomerManagement(req, state, currentOrder);
      if (body.expectedCustomerId !== String(currentOrder.customerId ?? "") || body.expectedApprovalVersion !== newCustomerApprovalVersion(currentOrder)) {
        throw httpError(409, "订单客户或新客申请已变化，请刷新后重试", "NEW_CUSTOMER_CUSTOMER_CONFLICT");
      }
      const customers = Array.isArray(state.customers) ? state.customers : [];
      let customer;
      if (hasCustomer) {
        requireModulePermissionForAuth(req, "customers", "create");
        if (!body.customer || typeof body.customer !== "object" || Array.isArray(body.customer)) throw httpError(400, "请填写客户资料");
        const fields = ["name", "phone", "wechat", "douyin", "customerType", "addedDate", "source", "address", "notes"];
        if (fields.some((key) => body.customer[key] !== undefined && (typeof body.customer[key] !== "string" || body.customer[key].length > 2000))) throw httpError(400, "客户资料格式不正确或内容过长");
        customer = normalizeCustomerInput({ ...Object.fromEntries(fields.filter((key) => body.customer[key] !== undefined).map((key) => [key, body.customer[key]])), id: uid("customer") });
        if (customers.some((item) => ["wechat", "phone"].some((key) => customer[key] && String(item?.[key] ?? "").trim() === customer[key]))) {
          throw httpError(409, "该微信或电话已有客户档案，请搜索并选择已有客户，避免重复建档", "CUSTOMER_DUPLICATE");
        }
        if (customers.some((item) => item?.id === customer.id)) throw httpError(409, "客户编号冲突，请重试");
      } else {
        if (typeof body.customerId !== "string" || !body.customerId.trim()) throw httpError(400, "请选择客户档案");
        const matches = customers.filter((item) => String(item?.id ?? "") === body.customerId.trim());
        if (matches.length !== 1 || !String(matches[0].name ?? "").trim()) throw httpError(409, "客户档案不存在、不唯一或缺少名称，请先核对客户资料", "NEW_CUSTOMER_IDENTITY_CONFLICT");
        customer = matches[0];
      }
      if (!hasCustomer && String(currentOrder.customerId ?? "") === customer.id) {
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, unchanged: true, order: currentOrder, customer: linkedCustomerMutationRecord(customer) }, { "Cache-Control": "no-store, private" });
        return;
      }
      if (currentOrder.payments?.some(isStoredValuePayment)) {
        throw httpError(409, "已抵扣储值的订单不能更换客户", "STORED_VALUE_ORDER_LOCKED");
      }
      if (currentOrder.voucher) throw httpError(409, "已使用抵扣券的订单不能更换客户", "ORDER_VOUCHER_LOCKED");
      const order = { ...currentOrder, customerId: customer.id };
      await ensureCustomerOrderOwner(client, stateId, { ...state, customers: [customer] }, order, body);
      const orders = target.orders.map((item) => item.id === currentOrder.id ? order : item);
      const operationLog = createOperationLog(req, "订单管理", "关联新客客户档案", `订单「${order.orderNo || order.id}」${hasCustomer ? "新建并" : ""}关联客户「${customer.name}」`);
      if (hasCustomer) {
        const sources = Array.isArray(state.customerSources) ? state.customerSources : [];
        await client.query(`UPDATE app_state SET data = jsonb_set(data, '{customers}', $2::jsonb, true), updated_at = now() WHERE id = $1`, [stateId, JSON.stringify([...customers, customer])]);
        if (customer.source && !sources.includes(customer.source)) {
          await client.query(`UPDATE app_state SET data = jsonb_set(data, '{customerSources}', $2::jsonb, true), updated_at = now() WHERE id = $1`, [stateId, JSON.stringify([...sources, customer.source])]);
        }
      }
      await client.query(`UPDATE app_state SET data = jsonb_set(jsonb_set(data, '{orders}', $2::jsonb, true), '{operationLogs}', $3::jsonb, true), updated_at = now() WHERE id = $1`,
        [stateId, JSON.stringify(orders), JSON.stringify(pushOperationLog(state.operationLogs, operationLog))]);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, order, customer: linkedCustomerMutationRecord(customer), operationLog }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error),
        ...(error.statusCode === 409 && currentOrder ? { order: currentOrder } : {}) }, { "Cache-Control": "no-store, private" });
    } finally { client?.release(); }
    return;
  }

  if (url.pathname === "/api/orders/new-customer/detail" && req.method === "GET") {
    try {
      const { rows } = await pool.query(NEW_CUSTOMER_EVIDENCE_SELECT, [stateId]);
      const state = rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const { order } = resolveUniqueOrderMutationTarget(state, url.searchParams.get("orderId"));
      requireVisibleSiteForAuth(req, state, order.siteId, "不能查看未授权场地的订单");
      const detail = newCustomerDetailForAccount(state, order, req.auth.account,
        await miniMemberships.newCustomerMembership(pool, order));
      const drafts = detail.canRequest && Array.isArray(state.newCustomerEvidenceAttachments) ? state.newCustomerEvidenceAttachments.filter((record) =>
        record.orderId === order.id && record.uploaderPersonnelId === req.auth.account.id && record.uploaderUsername === req.auth.account.username &&
        !evidenceIsBound(record) && !evidenceIsExpired(record)).map(newCustomerEvidenceMetadata) : [];
      sendJson(req, res, 200, { ok: true, ...detail, draftEvidenceAttachments: drafts }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, error?.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error) });
    }
    return;
  }

  if (["/api/orders/new-customer/request", "/api/orders/new-customer/review"].includes(url.pathname) && req.method === "POST") {
    const client = await pool.connect();
    let currentOrder = null;
    try {
      const body = JSON.parse(await readBody(req, 16 * 1024));
      await client.query("BEGIN");
      // This approval never rewrites prices, payments, stock, or the whole state.
      const { rows } = await client.query(
        `SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
                data -> 'orders' AS orders, data -> 'customers' AS customers,
                data -> 'shipments' AS shipments, data -> 'commissionLedgerV1' AS "commissionLedgerV1",
                data -> 'newCustomerEvidenceAttachments' AS "newCustomerEvidenceAttachments",
                data -> 'notifications' AS "notifications", data -> 'operationLogs' AS "operationLogs"
         FROM app_state WHERE id = $1 FOR UPDATE`, [stateId]
      );
      const state = rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const account = req.auth.account;
      const target = resolveAuthorizedLockedOrderTarget(req, state, body?.orderId);
      currentOrder = target.order;
      const review = url.pathname.endsWith("/review");
      const now = new Date().toISOString();
      let evidenceRecords = [];
      if (!review) {
        evidenceRecords = resolveEvidenceForSubmission(state.newCustomerEvidenceAttachments, normalizeNewCustomerEvidenceIds(body.evidenceIds), currentOrder, account);
      } else if (body.decision === "approve" && currentOrder.newCustomerApproval?.status === "pending" && currentOrder.newCustomerApproval.requestId === body.requestId) {
        if (account.accessRole !== "admin") throw httpError(403, "仅启用中的管理员可以审批新客提成", "NEW_CUSTOMER_ADMIN_REQUIRED");
        const approval = currentOrder.newCustomerApproval;
        evidenceRecords = resolveEvidenceForSubmission(state.newCustomerEvidenceAttachments,
          (Array.isArray(approval.evidenceAttachments) ? approval.evidenceAttachments : []).map((item) => item.id), currentOrder,
          { id: approval.contactPersonnelId, username: approval.requestedBy });
        if (evidenceRecords.some((record) => !Array.isArray(record.boundRequestIds) || !record.boundRequestIds.includes(approval.requestId))) {
          throw httpError(409, "此申请的凭证关联不正确，请驳回后补充重提", "NEW_CUSTOMER_EVIDENCE_UNVERIFIED");
        }
      }
      for (const record of evidenceRecords) await readNewCustomerEvidence(record);
      const membership = !review || (body.decision === "approve" && currentOrder.newCustomerApproval?.status === "pending")
        ? await miniMemberships.newCustomerMembership(client, currentOrder) : null;
      const verified = { membership, evidenceAttachments: evidenceRecords.map(newCustomerEvidenceMetadata) };
      const result = review ? planNewCustomerReview(state, currentOrder, account, body, now, verified)
        : planNewCustomerRequest(state, currentOrder, account, body, { requestId: uid("new-customer"), now, ...verified });
      if (result.unchanged) {
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, unchanged: true, order: currentOrder });
        return;
      }
      const nextOrder = result.order;
      const nextOrders = target.orders.map((order) => order.id === currentOrder.id ? nextOrder : order);
      const approval = nextOrder.newCustomerApproval;
      if (!review && evidenceRecords.length) {
        const ids = new Set(evidenceRecords.map((record) => record.id));
        const registry = state.newCustomerEvidenceAttachments.map((record) => ids.has(record.id)
          ? { ...record, boundRequestIds: [...new Set([...(record.boundRequestIds || []), approval.requestId])] } : record);
        await client.query("UPDATE app_state SET data = jsonb_set(data, '{newCustomerEvidenceAttachments}', $2::jsonb, true), updated_at = now() WHERE id = $1", [stateId, JSON.stringify(registry)]);
      }
      const notificationResult = review
        ? resolveNewCustomerApprovalNotifications(currentStationNotifications(state), approval.requestId, {
          resolution: approval.status, resolvedAt: now, resolvedBy: account.username,
          resolvedByName: account.name || account.username, resolutionNote: approval.reviewNote,
        })
        : ensureNewCustomerApprovalNotifications(currentStationNotifications(state), {
          approvalRequestId: approval.requestId, orderId: nextOrder.id, orderNo: nextOrder.orderNo,
          siteId: nextOrder.siteId, createdAt: now, createdBy: account.username,
          createdByName: account.name || account.username, reason: approval.reason,
          requester: { username: account.username, name: account.name || account.username },
          recipients: activeAdministratorRecipients(state.personnel),
        });
      const operationLog = createOperationLog(req, "订单管理", review ? "审批新客提成" : "申请新客提成",
        `订单「${nextOrder.orderNo || nextOrder.id}」${review ? approval.status === "approved" ? "新客 5% 提成已批准" : "新客提成申请已驳回" : "提交新客 5% 提成申请"}（申请 ${approval.requestId}）${approval.reviewNote ? `：${approval.reviewNote}` : ""}`);
      const commissionState = await commissionStateForMutation(client, state, { ...state, orders: nextOrders });
      await client.query(
        `UPDATE app_state SET data = jsonb_set(jsonb_set(
           jsonb_set(jsonb_set(data, '{orders}', $2::jsonb, true), '{operationLogs}', $3::jsonb, true),
           '{notifications}', $4::jsonb, true
         ), '{commissionLedgerV1}', $5::jsonb, true), updated_at = now() WHERE id = $1`,
        [stateId, JSON.stringify(nextOrders), JSON.stringify(pushOperationLog(state.operationLogs, operationLog)), JSON.stringify(notificationResult.notifications), JSON.stringify(commissionState.commissionLedgerV1)]
      );
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, order: nextOrder, operationLog });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error),
        ...(error?.statusCode === 409 && currentOrder ? { order: currentOrder } : {}),
      });
    } finally {
      client.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/owner-assignment/candidates" && req.method === "GET") {
    try {
      const { rows } = await pool.query("SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites FROM app_state WHERE id = $1", [stateId]);
      const state = rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      if (!["create", "update"].some((action) => orderPermissionAllowedForAccount(req.auth.account, action))) throw httpError(403, "当前账号没有订单操作权限");
      const siteId = requireVisibleSiteForAuth(req, state, url.searchParams.get("siteId"), "不能查看未授权场地的负责人");
      const personnel = (state.personnel ?? []).filter((person) =>
        !assignmentTargetBlockedReason(state, { siteId }, person, (account) => orderPermissionAllowedForAccount(account, "update") ||
          (account.id === req.auth.account.id && orderPermissionAllowedForAccount(account, "create"))))
        .map((person) => ({ id: person.id, name: person.name || person.username, username: person.username }));
      sendJson(req, res, 200, { ok: true, personnel, currentPersonnelId: req.auth.account.id });
    } catch (error) { sendJson(req, res, error.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error) }); }
    return;
  }

  if (url.pathname === "/api/orders/owner-assignment" && req.method === "GET") {
    try {
      const { rows } = await pool.query("SELECT data FROM app_state WHERE id = $1", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const { order } = resolveAuthorizedLockedOrderTarget(req, state, url.searchParams.get("orderId"));
      sendJson(req, res, 200, { ok: true, order, ...orderOwnerAssignmentDetail(state, order, req.auth.account, { canUpdateOrder: orderPermissionAllowedForAccount }) });
    } catch (error) { sendJson(req, res, error.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error) }); }
    return;
  }

  if (url.pathname === "/api/orders/owner-assignment/decision" && req.method === "POST") {
    let client;
    let currentOrder = null;
    try {
      const body = JSON.parse(await readBody(req, 16 * 1024));
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      const target = resolveAuthorizedLockedOrderTarget(req, state, body?.orderId);
      currentOrder = target.order;
      const now = new Date().toISOString();
      const actor = req.auth.account;
      const result = planOrderOwnerAssignmentDecision(state, currentOrder, actor, body, { now, canUpdateOrder: orderPermissionAllowedForAccount });
      if (result.unchanged) {
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, unchanged: true, order: currentOrder, ownerAssignment: currentOrder.ownerAssignment });
        return;
      }
      const order = result.order;
      let notifications = ownerAssignmentNotifications(currentStationNotifications(state), order, { now, actor, createId: () => uid("notice") });
      if (body.decision === "accept") {
        notifications = resolveCreditSaleNotifications(notifications, order.id, "owner_changed", actor.username, now).notifications;
        if (["pending", "approved"].includes(currentOrder.newCustomerApproval?.status)) notifications = resolveNewCustomerApprovalNotifications(notifications, currentOrder.newCustomerApproval.requestId, {
          resolution: "rejected", resolvedAt: now, resolvedBy: actor.username, resolvedByName: actor.name || actor.username,
          resolutionNote: order.newCustomerApproval.reviewNote,
        }).notifications;
      }
      const label = { accept: "接受负责人转交", reject: "拒绝负责人转交", cancel: "撤回负责人转交" }[body.decision];
      const operationLog = createOperationLog(req, "订单管理", label,
        `订单「${order.orderNo || order.id}」${label}（申请 ${order.ownerAssignment.requestId}），当前负责人：${order.contactPerson || "未填写"}${body.decision === "accept" ? "；原新客及赊销审批失效，提成按当前有效规则重算" : ""}`);
      const nextState = await commissionStateForMutation(client, state, {
        ...state, orders: target.orders.map((item) => item.id === order.id ? order : item), notifications,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      });
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [stateId, JSON.stringify(nextState)]);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, order, ownerAssignment: order.ownerAssignment, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error),
        ...(error.statusCode === 409 && currentOrder ? { order: currentOrder } : {}) });
    } finally { client?.release(); }
    return;
  }

  if (url.pathname === "/api/orders/create" && req.method === "POST") {
    let client;
    try {
      const body = normalizeLegacyDouyinOrderRequest(
        await externalizeDataUrls(JSON.parse(await readBody(req)))
      );
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await lockOrderEdit(client, stateId);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "create");
      const creator = req.auth.account;
      const orderInput = normalizeOrderMutationInput(state, body.customerId && !body.contactPersonnelId && !body.contactPerson
        ? { ...body, contactPersonnelId: creator.id } : body, null, { visibleSiteIds: visibleSiteIdsForAccount(creator, state) });
      requireVisibleSiteForAuth(req, state, orderInput.siteId, "不能在未授权场地创建订单");
      const orderId = resolveCreateRecordId({
        records: state.orders,
        requestedId: body.id,
        createId: () => uid("order"),
        label: "订单",
        conflictCode: "ORDER_ID_CONFLICT",
      });
      const draft = {
        id: orderId,
        orderNo: nextOrderNo(state),
        createdAt: nowDatetimeInChina(),
        ...orderInput,
        ...(body.orderFormSchemaVersion === 4 ? { orderFormSchemaVersion: 4 } : {}),
        ...(body.shippingSettlementVersion === 1 || orderInput.shippingSettlementTiming ? { shippingSettlementVersion: 1 } : {}),
        status: "pending",
        payments: [],
      };
      await ensureCustomerOrderOwner(client, stateId, state, draft, body, creator);
      await requireOrderMembership(client, state, draft);
      if (body.voucherId !== undefined) {
        await useOrderVoucher(client, stateId, draft, body.voucherId, creator.id, orderMinimumReturnFloorTotal(draft.items));
      }
      const ownerPlan = planOrderOwnerAssignment(state, null, draft, creator, body,
        { requestId: uid("order-owner"), canUpdateOrder: orderPermissionAllowedForAccount });
      const classifiedOrder = initializeCreatedOrderWholesaleTag(ownerPlan.order, body, req.auth.account);
      const order = captureOrderSalesAmount(classifiedOrder, nowDatetimeInChina(), "created");
      const nextOrders = [...(Array.isArray(state.orders) ? state.orders : []), order];
      const nextStock = setStockSoldForOrders(state, nextOrders);
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "添加记录",
        detail: `创建订单「${order.orderNo}」${order.isWholesaleOrder ? "，批发订单" : ""}${platformOrderNoForOrder(order) ? `，${platformOrderNoLabel(order.source)} ${platformOrderNoForOrder(order)}` : ""}，商品 ${order.items.length} 条${order.voucher ? `，抵扣券 ¥${order.voucher.amount}` : ""}${ownerPlan.requested ? `，申请转交负责人给 ${order.ownerAssignment.toName}，接受前由 ${order.contactPerson} 负责（申请 ${order.ownerAssignment.requestId}）` : ""}`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        stock: nextStock,
        notifications: ownerAssignmentNotifications(currentStationNotifications(state), order, { now: new Date().toISOString(), actor: req.auth.account, createId: () => uid("notice") }),
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await saveOrderEdit(client, stateId, persisted, state);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, state, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        order,
        orders: visibleNextState.orders,
        stock: visibleNextState.stock,
        inventoryProjection: visibleNextState.inventoryProjection,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      console.warn("[orders/create]", diagnosticCode(error));
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error),
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/update" && req.method === "POST") {
    let client;
    try {
      const body = normalizeLegacyDouyinOrderRequest(
        await externalizeDataUrls(JSON.parse(await readBody(req)))
      );
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await lockOrderEdit(client, stateId);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");
      const orders = Array.isArray(state.orders) ? state.orders : [];
      const orderId = String(body.orderId ?? body.id ?? "");
      const orderMatches = orders.filter((order) => String(order?.id ?? "") === orderId);
      if (orderMatches.length > 1) {
        const error = new Error("订单 ID 不唯一，请先修复数据后再操作");
        error.statusCode = 409;
        error.code = "ORDER_ID_NOT_UNIQUE";
        throw error;
      }
      const currentOrder = orderMatches[0];
      if (!currentOrder) throw new Error("订单不存在，请刷新后重试");
      requireVisibleSiteForAuth(req, state, currentOrder.siteId, "不能修改未授权场地的订单");
      assertOrderBusinessMutationOwner(state, currentOrder, req.auth.account);
      if (currentOrder.status === "completed") throw new Error("已完成订单不能再编辑");
      if (Object.prototype.hasOwnProperty.call(body, "status") && body.status !== currentOrder.status) {
        throw httpError(409, "订单状态必须通过对应业务入口修改", "ORDER_STATUS_DEDICATED_REQUIRED");
      }
      const nextOrderInput = normalizeOrderMutationInput(state, body, currentOrder, {
        visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, state),
      });
      const nextItemIds = new Set(nextOrderInput.items.map((item) => item.stockItemId));
      const removedItemIds = (Array.isArray(currentOrder.items) ? currentOrder.items : [])
        .map((item) => String(item?.stockItemId ?? ""))
        .filter((id) => id && !nextItemIds.has(id));
      const blockingShipmentIds = shipmentActiveStockIds(state);
      const removedShippedIds = removedItemIds.filter((id) => blockingShipmentIds.has(id));
      if (removedShippedIds.length > 0) throw new Error("已出库或发货的商品不能直接从订单中删除");

      const ownerPlan = planOrderOwnerAssignment(state, currentOrder, {
        ...currentOrder,
        ...nextOrderInput,
        ...(currentOrder.shippingSettlementVersion === 1 || currentOrder.shippingSettlementTiming ? { shippingSettlementVersion: 1 } : {}),
      }, req.auth.account, body, { requestId: uid("order-owner"), canUpdateOrder: orderPermissionAllowedForAccount });
      const classifiedOrder = synchronizeUpdatedOrderWholesaleTag(currentOrder, ownerPlan.order, body, req.auth.account);
      if (currentOrder.customerId !== classifiedOrder.customerId) {
        await ensureCustomerOrderOwner(client, stateId, state, classifiedOrder, body);
      }
      // Keep ordinary edits to historical orders available. Recheck an exemption
      // when changing the customer or switching into or out of wholesale.
      if ((currentOrder.source === "批发") !== (classifiedOrder.source === "批发") ||
          (classifiedOrder.source === "批发" && currentOrder.customerId !== classifiedOrder.customerId)) {
        await requireOrderMembership(client, state, classifiedOrder);
      }
      let nextOrder = applyOrderSalesAmountRevision(currentOrder, classifiedOrder, { time: nowDatetimeInChina(), operator });
      const logId = uid("log");
      const changedAt = new Date().toISOString();
      if (removedItemIds.length) {
        nextOrder = { ...nextOrder, orderItemHistory: appendOrderItemHistory(state, currentOrder, {
          id: logId, time: changedAt, kind: "remove", stockItemIds: removedItemIds,
        }) };
      }
      let nextNotifications = ownerAssignmentNotifications(currentStationNotifications(state), nextOrder, { now: new Date().toISOString(), actor: req.auth.account, createId: () => uid("notice") });
      let creditApprovalCleared = false;
      const creditTermsChanged = creditApprovalSensitiveSnapshot(currentOrder) !== creditApprovalSensitiveSnapshot(nextOrder);
      if (creditTermsChanged) {
        if (currentOrder.creditSaleApproval) {
          const { creditSaleApproval: _removedApproval, ...orderWithoutApproval } = nextOrder;
          nextOrder = orderWithoutApproval;
          creditApprovalCleared = true;
        }
        nextNotifications = resolveCreditSaleNotifications(
          nextNotifications,
          orderId,
          "order_updated",
          operator,
          new Date().toISOString()
        ).notifications;
      }
      const nextOrders = orders.map((order) => String(order?.id ?? "") === orderId ? nextOrder : order);
      const nextStock = setStockSoldForOrders(state, nextOrders);
      const operationLog = {
        id: logId,
        time: changedAt,
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: `修改订单「${nextOrder.orderNo}」${(currentOrder.source === "批发") !== (nextOrder.source === "批发") ? `，订单来源由 ${orderSourceLabel(currentOrder.source)} 改为 ${orderSourceLabel(nextOrder.source)}，${nextOrder.isWholesaleOrder ? "标记为批发订单" : "取消批发标记"}` : ""}${creditApprovalCleared ? "，原赊销确认已失效" : ""}${ownerPlan.requested ? `，申请转交负责人给 ${nextOrder.ownerAssignment.toName}，接受前由 ${nextOrder.contactPerson || "原负责人"} 负责（申请 ${nextOrder.ownerAssignment.requestId}）` : ""}`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        stock: nextStock,
        notifications: nextNotifications,
        ...orderReleaseHistoryPatch(req, state, { orders: nextOrders, stock: nextStock }, "order_update", operationLog.time),
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await saveOrderEdit(client, stateId, persisted, state);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, state, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        order: nextOrder,
        orders: visibleNextState.orders,
        stock: visibleNextState.stock,
        inventoryProjection: visibleNextState.inventoryProjection,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      console.warn("[orders/update]", diagnosticCode(error));
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error),
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/payment-candidates" && req.method === "GET") {
    try {
      requireOrderPermissionForAuth(req, "update");
      const state = await readOrderPanel(pool, stateId);
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");
      const visibleState = siteVisibilityFilteredState(state, req.auth?.account);
      const requestedSiteId = normalizeSiteScope(url.searchParams.get("siteId") ?? ALL_SITE_ID);
      const visibleOrders = requestedSiteId === ALL_SITE_ID
        ? (visibleState.orders ?? [])
        : (siteFilteredState(visibleState, requestedSiteId).orders ?? []);
      const ownedOrders = visibleOrders.filter((order) => isOrderBusinessMutationOwner(state, order, req.auth.account));
      const ownedById = new Map(ownedOrders.map((order) => [String(order?.id ?? ""), order]));
      const siteIds = requestedSiteId === ALL_SITE_ID
        ? visibleSiteIdsForAccount(req.auth?.account, state)
        : [requestedSiteId];
      const statementResult = await pool.query(
        `SELECT * FROM finance_payment_statements
         WHERE state_id = $1 AND site_id = ANY($2::text[]) AND match_status = 'unmatched' AND direction = 'income'
         ORDER BY occurred_at DESC, created_at DESC
         LIMIT 300`,
        [stateId, siteIds]
      );
      const candidates = statementResult.rows.flatMap((row) => {
        const statement = paymentStatementFromRow(row);
        const relevantCandidates = statement.candidates.filter((candidate) => ownedById.has(String(candidate?.orderId ?? "")));
        if (relevantCandidates.length === 0) return [];
        return [{
          id: statement.id,
          siteId: statement.siteId,
          paymentMethodName: statement.paymentMethodName,
          channel: statement.channel,
          account: statement.account,
          externalTransactionNo: statement.externalTransactionNo,
          occurredAt: statement.occurredAt,
          amount: statement.amount,
          payerName: statement.payerName,
          notes: statement.notes,
          matchReason: statement.matchReason,
          candidates: relevantCandidates.map((candidate) => {
            const order = ownedById.get(String(candidate?.orderId ?? ""));
            return {
              ...candidate,
              orderNo: String(order?.orderNo ?? candidate?.orderNo ?? ""),
              contactPerson: String(order?.contactPerson ?? candidate?.contactPerson ?? ""),
            };
          }),
        }];
      });
      const cashOrders = ownedOrders.flatMap((order) => {
        if (normalizePaymentChannel(order?.paymentChannel) !== "cash" || order?.status === "cancelled") return [];
        const profile = financeMatchingOrderProfiles({ ...visibleState, orders: [order] })[0];
        if (!profile || profile.matchingOutstanding <= 0.005) return [];
        return [{
          orderId: profile.id,
          orderNo: profile.orderNo,
          contactPerson: profile.contactPerson,
          outstanding: profile.matchingOutstanding,
        }];
      });
      sendJson(req, res, 200, { ok: true, candidates, cashOrders });
    } catch (error) {
      sendJson(req, res, 403, { ok: false, error: clientErrorText(error) || "待认领收款加载失败" });
    }
    return;
  }

  if (url.pathname === "/api/orders/payment-claim" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");
      const { order: currentOrder, orders } = resolveAuthorizedLockedOrderTarget(req, state, body.orderId);
      assertOrderBusinessMutationOwner(state, currentOrder, req.auth.account);
      if (normalizePaymentChannel(currentOrder.paymentChannel) !== "cash") throw new Error("只有现金订单需要人工登记收款");
      throw httpError(400, "登记现金收款也必须上传图片凭证，请在订单收银台上传收款凭证", "PAYMENT_PROOF_EVIDENCE_REQUIRED");
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "现金收款登记失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/payment-correction" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req));
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireModulePermissionForAuth(req, "finance", "update");
      const { order, orders } = resolveAuthorizedLockedOrderTarget(req, state, body.orderId);
      const operator = authenticatedOperator(req);
      const plan = planPaymentCorrection(state, order, body, {
        amountDue: calcAmountDueForOrder(order, state.shipments),
        amountDueForOrder: next => calcAmountDueForOrder(next, state.shipments),
        operator, now: nowDatetimeInChina(),
        createId: uid, normalizePayment: normalizePaymentRecord,
      });
      let nextState = state;
      let operationLog;
      if (!plan.repeated) {
        if (plan.correction.replacementPayment && plan.correction.replacementPayment.type !== "refund") await assertUploadedReceiptImages(plan.correction.replacementPayment.proof);
        const affected = new Set(plan.correction.affectedClaimIds);
        let notifications = currentStationNotifications(state).map(notice => notice.type === "payment_proof" && affected.has(notice.claimId) && notice.status === "pending"
          ? { ...notice, status: "completed", resolvedAt: new Date().toISOString(), resolution: "rejected" } : notice);
        const owner = creditSaleOrderOwner(state.personnel, order);
        if (owner) for (const claimId of affected) notifications.unshift({
          id: uid("notice"), type: "payment_proof", status: "completed", notificationRole: "requester", resolution: "rejected",
          title: "收款记录已更正，请补正付款凭证", message: `订单「${order.orderNo}」；原因：${plan.correction.reason}`,
          createdAt: new Date().toISOString(), createdBy: operator, readAt: "", recipientUsername: owner.username,
          recipientName: owner.name || owner.username, siteId: order.siteId, orderId: order.id, orderNo: order.orderNo, claimId,
        });
        operationLog = { id: uid("log"), time: new Date().toISOString(), operator, module: "财务管理",
          action: plan.correction.action === "void" ? "撤销登记" : "更正流水",
          detail: `订单「${order.orderNo}」${plan.correction.action === "void" ? "撤销" : "更正"}资金记录 ¥${Number(plan.correction.originalPayment.amount).toFixed(2)}；原因：${plan.correction.reason}${plan.reopened ? "；订单恢复未完成" : ""}` };
        nextState = { ...state, orders: orders.map(item => item.id === order.id ? plan.order : item), notifications,
          operationLogs: pushOperationLog(state.operationLogs, operationLog) };
        nextState = await commissionStateForMutation(client, state, nextState);
        await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [stateId, JSON.stringify(nextState)]);
      }
      await client.query("COMMIT");
      const visible = siteVisibilityFilteredState(nextState, req.auth.account);
      sendJson(req, res, 200, { ok: true, order: plan.order, orders: visible.orders, operationLog,
        correction: plan.correction, reopened: plan.reopened, proofResubmissionRequired: plan.proofResubmissionRequired });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 400, { ok: false, ...(error.code ? { code: error.code } : {}), error: clientErrorText(error) });
    } finally { client?.release(); }
    return;
  }

  if (url.pathname === "/api/orders/payment" && req.method === "POST") {
    let client;
    try {
      const body = await externalizeDataUrls(JSON.parse(await readBody(req)));
      const operator = authenticatedOperator(req);
      const action = String(body.action ?? "").trim();
      const permissionAction = action === "add"
        ? "create"
        : action === "update" || action === "verify"
          ? "update"
          : action === "delete"
            ? "delete"
            : "";
      if (!permissionAction) throw new Error("不支持的资金记录操作");

      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireModulePermissionForAuth(req, "finance", permissionAction);

      const { order: currentOrder, orders } = resolveAuthorizedLockedOrderTarget(req, state, body.orderId);
      const orderId = String(currentOrder.id ?? "");

      if (["update", "delete"].includes(action)) throw httpError(409, "请使用撤销登记或更正流水，保留原记录和操作原因", "PAYMENT_CORRECTION_DEDICATED_REQUIRED");

      const currentPayments = Array.isArray(currentOrder.payments) ? currentOrder.payments : [];
      let nextPayments = currentPayments;
      const requestedPaymentId = String(body.paymentId ?? body.payment?.id ?? "");
      if (action === "add" ? body.payment?.recordSource === "stored_value"
        : currentPayments.some(payment => payment.id === requestedPaymentId && isStoredValuePayment(payment))) {
        throw httpError(409, "储值抵扣只能由审批入账，不能直接修改", "STORED_VALUE_APPROVAL_REQUIRED");
      }
      if (["update", "delete"].includes(action) && paymentClaims(currentOrder).some(claim =>
        claim.status === "approved" && claim.paymentId === requestedPaymentId)) {
        throw httpError(409, "该收款已关联核验通过的付款凭证，不能直接修改或删除，请保留原收款并单独登记退款", "PAYMENT_PROOF_PAYMENT_LOCKED");
      }

      let detail = "";

      if (action === "add") {
        assertRefundMetadataUnchanged({}, body.payment ?? {}, { partial: true });
        assertShippingPaymentMetadataUnchanged({}, body.payment ?? {}, { partial: true });
        const incomingPayment = normalizePaymentRecord({
          ...(body.payment ?? {}),
          verificationStatus: "pending",
          recordSource: "finance",
          recordedBy: operator,
          verifiedAt: "",
          verifiedBy: "",
        });
        const paymentMethodSnapshot = usesOrderCashier(currentOrder)
          ? resolveOrderCashierMethod(state.systemSettings, currentOrder, incomingPayment)
          : resolvePaymentMethodSnapshot(state.systemSettings, incomingPayment, {
            paymentMethodId: currentOrder.paymentMethodId,
            paymentMethodName: currentOrder.paymentMethodName,
            channel: currentOrder.paymentChannel,
            account: currentOrder.paymentAccount,
          });
        const payment = normalizePaymentRecord({
          ...incomingPayment,
          ...paymentMethodSnapshot,
          ...(incomingPayment.type === "refund" ? refundMetadataForOrder(currentOrder, state.shipments, { time: incomingPayment.time }) : {}),
        });
        if (payment.type !== "refund") {
          if (payment.amount <= 0) throw httpError(400, "收款金额必须大于0", "PAYMENT_PROOF_AMOUNT");
          await assertUploadedReceiptImages(payment.proof);
        }
        if (currentPayments.some((item) => String(item?.id ?? "") === payment.id)) {
          throw new Error("资金记录已存在，请刷新后重试");
        }
        if (payment.type === "refund" && hasShippingSettlement(currentOrder)) {
          const allocation = validateOrderRefundAllocation(currentOrder, payment.amount);
          if (allocation) payment.shippingAmount = allocation.shippingAmount;
        }
        if (payment.type !== "refund" && hasShippingSettlement(currentOrder)) {
          const allocation = validateShippingReceipt(currentOrder, state.shipments, payment.amount, payment.type === "shipping_fee" ? "shipping_fee" : "order");
          if (allocation) payment.shippingAmount = allocation.shippingAmount;
        }
        if (payment.type !== "refund") {
          const committed = registeredOrderCashSummary(currentOrder).netRecorded;
          if (committed + payment.amount - calcRegisteredAmountDueForOrder(currentOrder, state.shipments) > 0.005) {
            throw httpError(409, "本次收款与已有收款、付款凭证（含待核验）合计超过订单应收；请核对原记录，补图请使用补传付款凭证，避免重复登记", "PAYMENT_PROOF_PAYMENT_OVERLAP");
          }
        }
        nextPayments = [...currentPayments, payment];
        detail = `订单「${currentOrder.orderNo}」补录${paymentTypeLabel(payment.type)} ¥${payment.amount.toFixed(2)}，待核销`;
      } else if (action === "update") {
        const incomingId = String(body.payment?.id ?? "");
        const currentPayment = currentPayments.find((item) => String(item?.id ?? "") === incomingId);
        if (!currentPayment) {
          throw new Error("资金记录不存在，请刷新后重试");
        }
        assertRefundMetadataUnchanged(currentPayment, body.payment ?? {}, { partial: true });
        assertShippingPaymentMetadataUnchanged(currentPayment, body.payment ?? {}, { partial: true });
        if (SHIPPING_PAYMENT_METADATA.some(key => currentPayment[key] != null)) throw httpError(409, "已分配运费的资金记录不能改写，请保留原记录并单独登记差额", "SHIPPING_PAYMENT_METADATA_IMMUTABLE");
        if (currentPayment.refundStage && body.payment?.type && body.payment.type !== currentPayment.type) {
          throw httpError(409, "已登记退款的业务类型不能改写，请保留原退款记录", "ORDER_SALES_SNAPSHOT_IMMUTABLE");
        }
        if (currentPayment?.recordSource === "statement" || currentPayment?.statementId) {
          throw new Error("账单导入的资金记录不能手工修改，请先解除流水关联");
        }
        const incomingPayment = normalizePaymentRecord({
          ...currentPayment,
          ...(body.payment ?? {}),
          verificationStatus: paymentVerificationStatus(currentPayment),
          recordSource: currentPayment?.recordSource || "finance",
          recordedBy: currentPayment?.recordedBy || operator,
          verifiedAt: currentPayment?.verifiedAt || "",
          verifiedBy: currentPayment?.verifiedBy || "",
        });
        const paymentMethodSnapshot = usesOrderCashier(currentOrder)
          ? resolveOrderCashierMethod(state.systemSettings, currentOrder, incomingPayment, currentPayment)
          : resolvePaymentMethodSnapshot(state.systemSettings, incomingPayment, currentPayment);
        const payment = normalizePaymentRecord({
          ...incomingPayment,
          ...paymentMethodSnapshot,
          ...(incomingPayment.type === "refund" && currentPayment.type !== "refund"
            ? refundMetadataForOrder(currentOrder, state.shipments, { time: incomingPayment.time }) : {}),
        });
        nextPayments = currentPayments.map((item) => String(item?.id ?? "") === payment.id ? payment : item);
        detail = `订单「${currentOrder.orderNo}」修改${paymentTypeLabel(payment.type)}记录 ¥${payment.amount.toFixed(2)}`;
      } else if (action === "verify") {
        const paymentId = String(body.paymentId ?? body.payment?.id ?? "");
        const currentPayment = currentPayments.find((item) => String(item?.id ?? "") === paymentId);
        if (!currentPayment) throw new Error("资金记录不存在，请刷新后重试");
        if (isPaymentVerified(currentPayment)) throw new Error("该资金记录已经核销");
        if (currentPayment.type !== "refund") {
          const proofState = receiptPaymentProofState(currentOrder, currentPayment);
          if (proofState !== "complete") throw httpError(400, proofState === "pending" ? "请在付款凭证中查看图片并核验，不能绕过凭证审核" : "该收款缺少图片凭证，请先由订单负责人补传", "PAYMENT_PROOF_EVIDENCE_REQUIRED");
          if (Array.isArray(currentPayment.proof) && currentPayment.proof.some(isReceiptProofImageUrl)) await assertUploadedReceiptImages(currentPayment.proof);
        }
        const payment = normalizePaymentRecord({
          ...currentPayment,
          verificationStatus: "verified",
          verifiedAt: nowDatetimeInChina(),
          verifiedBy: operator,
        });
        nextPayments = currentPayments.map((item) => String(item?.id ?? "") === payment.id ? payment : item);
        detail = `订单「${currentOrder.orderNo}」核销${paymentTypeLabel(payment.type)} ¥${payment.amount.toFixed(2)}（${paymentChannelLabel(payment.channel)}）`;
      } else {
        const paymentId = String(body.paymentId ?? body.payment?.id ?? "");
        const deletingPayment = currentPayments.find((item) => String(item?.id ?? "") === paymentId);
        if (!deletingPayment) throw new Error("资金记录不存在，请刷新后重试");
        if (SHIPPING_PAYMENT_METADATA.some(key => deletingPayment[key] != null)) throw httpError(409, "已分配运费的资金记录不能删除，请保留原记录并单独登记差额", "SHIPPING_PAYMENT_METADATA_IMMUTABLE");
        if (deletingPayment?.recordSource === "statement" || deletingPayment?.statementId) {
          throw new Error("账单导入的资金记录不能直接删除，请使用解除流水关联");
        }
        nextPayments = currentPayments.filter((item) => String(item?.id ?? "") !== paymentId);
        detail = `订单「${currentOrder.orderNo}」删除${paymentTypeLabel(deletingPayment.type)}记录 ¥${Number(deletingPayment.amount ?? 0).toFixed(2)}`;
      }

      const nextOrder = { ...currentOrder, payments: nextPayments };
      const nextOrders = orders.map((order) => String(order?.id ?? "") === orderId ? nextOrder : order);
      let nextNotifications = currentStationNotifications(state);
      const nextGate = shipmentPaymentGateForOrder(nextOrder, state.shipments);
      if (nextGate.status === "verified" || nextGate.status === "platform_exempt") {
        nextNotifications = resolveCreditSaleNotifications(
          nextNotifications,
          orderId,
          nextGate.status === "verified" ? "finance_verified" : "platform_exempt",
          operator,
          new Date().toISOString()
        ).notifications;
      }
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "财务管理",
        action: action === "add" ? "添加记录" : action === "update" ? "修改记录" : action === "verify" ? "核销记录" : "删除记录",
        detail,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        notifications: nextNotifications,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };

      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [stateId, JSON.stringify(await commissionStateForMutation(client, state, nextState))]);
      if (action === "verify") {
        const verifiedPayment = nextPayments.find((payment) => String(payment?.id ?? "") === String(body.paymentId ?? body.payment?.id ?? ""));
        if (verifiedPayment?.statementId) {
          const updatedStatement = await client.query(
            `UPDATE finance_payment_statements
             SET match_status = 'verified', verified_at = now(), verified_by = $3
             WHERE id = $1 AND state_id = $2 AND matched_payment_id = $4
             RETURNING batch_id`,
            [verifiedPayment.statementId, stateId, operator, verifiedPayment.id]
          );
          if (updatedStatement.rowCount === 0) throw new Error("关联账单流水不存在，不能完成核销");
          await refreshStatementBatchMatchCounts(client, updatedStatement.rows[0]?.batch_id);
        }
      }
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(nextState, req.auth?.account);
      sendJson(req, res, 200, {
        ok: true,
        order: nextOrder,
        orders: visibleNextState.orders,
        inventoryProjection: visibleNextState.inventoryProjection,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error),
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/shipping-settlement" && req.method === "GET") {
    try {
      const state = await readOrderPanel(pool, stateId);
      refreshLockedOrderMutationAuth(req, state);
      if (!["orders", "finance"].some(module => ["create", "update", "delete"].some(action => hasModulePermission(req.auth.account, module, action)))) {
        throw httpError(403, "当前账号没有订单或财务模块的操作权限", "SHIPPING_SETTLEMENT_FORBIDDEN");
      }
      const { order } = resolveAuthorizedLockedOrderTarget(req, state, url.searchParams.get("orderId"));
      const canManageProof = canSubmitPaymentProof(state, order, req.auth.account) && hasModulePermission(req.auth.account, "orders", "update");
      const canReadProof = canManageProof || hasModulePermission(req.auth.account, "finance", "update");
      sendJson(req, res, 200, {
        ok: true, orderId: order.id,
        shippingSettlement: shippingSettlementDetail(order, state.shipments),
        registeredCash: registeredOrderCashSummary(order),
        canRefund: canManageProof && hasShippingSettlement(order) && order.status !== "cancelled",
        paymentMethods: canManageProof ? orderCashierPaymentMethods(state.systemSettings, order) : [],
        refunds: (order.payments ?? []).filter(isShippingRefund).map(payment => canReadProof ? payment : { ...payment, proof: [], evidenceAttachments: [] }),
      });
    } catch (error) {
      sendJson(req, res, error.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error) });
    }
    return;
  }

  if (url.pathname === "/api/orders/shipping-refund" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const allowed = new Set(["orderId", "id", "expectedVersion", "amount", "time", "paymentMethodId", "notes", "evidenceIds"]);
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !allowed.has(key))) {
        throw httpError(400, "运费退款请求格式不正确", "SHIPPING_REFUND_INVALID_REQUEST");
      }
      if (typeof body.time === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(body.time)) body.time += "+08:00";
      const paymentId = String(body.id ?? "").trim();
      if (!/^[A-Za-z0-9_-]{8,100}$/.test(paymentId)) throw httpError(400, "缺少有效退款流水编号，请重新操作", "SHIPPING_REFUND_ID_REQUIRED");
      client = await pool.connect();
      await client.query("BEGIN");
      const state = (await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId])).rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireModulePermissionForAuth(req, "orders", "update");
      const { order, orders } = resolveAuthorizedLockedOrderTarget(req, state, body.orderId);
      if (!canSubmitPaymentProof(state, order, req.auth.account)) throw httpError(403, "仅当前订单负责人或管理员可以登记运费差额退款", "SHIPPING_REFUND_OWNER_REQUIRED");
      const allPayments = orders.flatMap(item => (item.payments ?? []).map(payment => ({ orderId: item.id, payment })));
      const duplicate = allPayments.filter(item => String(item.payment.id) === paymentId);
      if (duplicate.length) {
        const existing = duplicate[0].payment;
        if (duplicate.length !== 1 || duplicate[0].orderId !== order.id || !isShippingRefund(existing) ||
            Number(existing.amount) !== Number(body.amount) || String(existing.time) !== String(body.time) ||
            String(existing.notes ?? "") !== String(body.notes ?? "").trim().slice(0, 1000) ||
            String(existing.paymentMethodId ?? "") !== String(body.paymentMethodId ?? "") ||
            stableJson((existing.evidenceAttachments ?? []).map(item => item.id).sort()) !== stableJson([...(body.evidenceIds ?? [])].sort())) {
          throw httpError(409, "退款流水编号已存在且内容不同，请刷新后核对", "SHIPPING_REFUND_ID_CONFLICT");
        }
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, order, payment: existing, shippingSettlement: shippingSettlementDetail(order, state.shipments), idempotent: true });
        return;
      }
      const summary = shippingSettlementDetail(order, state.shipments);
      if (!body.expectedVersion || body.expectedVersion !== summary.version) throw httpError(409, "运费、收款或退款记录已变化，请刷新核对后重试", "SHIPPING_SETTLEMENT_CONFLICT");
      if (!Array.isArray(body.evidenceIds) || body.evidenceIds.length === 0) throw httpError(400, "请上传实际退还运费的图片凭证", "SHIPPING_REFUND_PROOF_REQUIRED");
      const evidence = resolveShippingRefundEvidence(state.paymentEvidenceAttachments, body.evidenceIds, order, req.auth.account);
      for (const attachment of evidence) {
        if ((attachment.boundClaimIds ?? []).length) throw httpError(409, "该凭证已用于其他收退款，请上传本次退款凭证", "SHIPPING_REFUND_PROOF_USED");
        let handle;
        try {
          handle = await open(paymentEvidencePath(uploadDir, attachment.id), fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
          const info = await handle.stat();
          if (!info.isFile() || info.size > PAYMENT_EVIDENCE_MAX_BYTES * 2) throw new Error("invalid evidence");
          decryptPaymentEvidence(await handle.readFile(), attachment, personnelDataKeyring);
        } catch {
          throw httpError(409, "退款凭证暂不可用，请重新上传后重试", "SHIPPING_REFUND_PROOF_UNAVAILABLE");
        } finally { await handle?.close(); }
      }
      const method = usesOrderCashier(order)
        ? resolveOrderCashierMethod(state.systemSettings, order, { paymentMethodId: body.paymentMethodId })
        : resolvePaymentMethodSnapshot(state.systemSettings, { paymentMethodId: body.paymentMethodId }, {
          paymentMethodId: order.paymentMethodId, paymentMethodName: order.paymentMethodName, channel: order.paymentChannel, account: order.paymentAccount,
        });
      if (!usesOrderCashier(order) && method.channel !== order.paymentChannel) throw httpError(400, "请使用订单对应渠道登记运费退款", "SHIPPING_REFUND_CHANNEL_INVALID");
      const now = nowDatetimeInChina();
      if (!body.time || new Date(body.time).getTime() > Date.now() + 60_000) throw httpError(400, "退款时间不能为空或晚于当前时间", "SHIPPING_REFUND_TIME");
      const planned = planShippingRefund(order, state.shipments, body, {
        now, account: req.auth.account, createId: () => paymentId,
        finalAmountDue: calcAmountDueForOrder(order, state.shipments),
        methodSnapshot: { ...method, refundMethod: refundMethodForChannel(method.channel) },
      });
      planned.payment.evidenceAttachments = evidence.map(paymentEvidenceMetadata);
      planned.payment.proof = [];
      const nextOrder = planned.order;
      const operationLog = createOperationLog(req, "订单管理", "退运费差额", `订单「${order.orderNo || order.id}」登记实际退运费 ¥${planned.payment.amount.toFixed(2)}，待财务核验，按${planned.payment.refundStage === "before_shipment" ? "发货前" : "发货后"}退款统计`);
      const boundIds = new Set(evidence.map(item => item.id));
      const nextState = { ...state,
        orders: orders.map(item => item.id === order.id ? nextOrder : item),
        paymentEvidenceAttachments: (state.paymentEvidenceAttachments ?? []).map(item => boundIds.has(item.id) ? { ...item, boundClaimIds: [`shipping-refund:${paymentId}`] } : item),
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1", [stateId, JSON.stringify(await commissionStateForMutation(client, state, nextState))]);
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, order: nextOrder, orders: siteVisibilityFilteredState(nextState, req.auth.account).orders,
        payment: planned.payment, operationLog, shippingSettlement: shippingSettlementDetail(nextOrder, state.shipments) });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error.statusCode || 400, { ok: false, code: error.code, error: clientErrorText(error) || "运费退款登记失败" });
    } finally { client?.release(); }
    return;
  }

  if (url.pathname === "/api/orders/refund" && req.method === "POST") {
    let client;
    try {
      const body = await externalizeDataUrls(JSON.parse(await readBody(req)));
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await lockOrderEdit(client, stateId);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");

      const { order: currentOrder, orders } = resolveAuthorizedLockedOrderTarget(req, state, body.orderId);
      assertOrderBusinessMutationOwner(state, currentOrder, req.auth.account);
      const orderId = String(currentOrder.id ?? "");
      if (currentOrder.status === "cancelled") throw new Error("已取消订单不能登记退款");
      const currentPayments = Array.isArray(currentOrder.payments) ? currentOrder.payments : [];
      const paymentId = String(body.id || uid("pay"));
      if (currentPayments.some(payment => String(payment?.id ?? "") === paymentId)) {
        throw new Error("退款记录已存在，请刷新后重试");
      }
      if (body.expectedVersion != null && body.expectedVersion !== shippingSettlementDetail(currentOrder, state.shipments).version) {
        throw httpError(409, "订单收款、退款或运费已变化，请刷新核对后再登记退款", "SHIPPING_SETTLEMENT_CONFLICT");
      }

      // Historical orders may have no original payment channel/account. Let
      // this refund choose a configured method without inventing or rewriting
      // the old receipt. Old forms omit it or send an empty ID; both retain
      // the valid legacy behavior. Cashier orders still require a selection.
      const refundMethod = usesOrderCashier(currentOrder) || String(body.paymentMethodId ?? "").trim()
        ? resolveOrderCashierMethod(state.systemSettings, currentOrder, { paymentMethodId: body.paymentMethodId }) : null;
      const channel = refundMethod?.channel || normalizePaymentChannel(currentOrder.paymentChannel);
      if (!channel) throw httpError(400, "历史订单未记录退款渠道，请为本次退款选择已配置的付款方式和账户", "ORDER_REFUND_METHOD_REQUIRED");
      const account = refundMethod?.account || String(currentOrder.paymentAccount ?? "").trim() ||
        configuredPaymentMethod(state.systemSettings, currentOrder.paymentMethodId || channel)?.account || "";
      if (!account) throw httpError(400, "历史订单未记录有效账户，请为本次退款选择已配置的付款方式和账户", "ORDER_REFUND_METHOD_REQUIRED");
      const amount = normalizeMoney(body.amount, "Refund amount");
      if (amount <= 0) throw new Error("退款金额必须大于 0");
      // Business registration does not wait for finance. Claims and payments
      // are de-duplicated, and every registered refund reserves money at once.
      const registeredCash = registeredOrderCashSummary(currentOrder);
      if (registeredCash.invalidRecordCount || amount - registeredCash.availableRefund > 0.005) {
        throw httpError(409, `当前最多可登记退款 ¥${registeredCash.availableRefund.toFixed(2)}，按有效已登记收款扣除全部已登记退款计算`, "ORDER_REFUND_EXCEEDS_RECEIPTS");
      }
      const refundAllocation = validateOrderRefundAllocation(currentOrder, amount);
      const payment = normalizePaymentRecord({
        id: paymentId,
        time: body.time || nowDatetimeInChina(),
        type: "refund",
        amount,
        paymentMethodId: refundMethod?.paymentMethodId || currentOrder.paymentMethodId,
        paymentMethodName: refundMethod?.paymentMethodName || currentOrder.paymentMethodName || paymentChannelLabel(channel),
        channel,
        account,
        externalTransactionNo: "",
        verificationStatus: "pending",
        recordSource: "order",
        refundMethod: refundMethodForChannel(channel),
        recordedBy: operator,
        proof: body.proof,
        notes: body.notes,
        ...refundMetadataForOrder(currentOrder, state.shipments, { time: body.time || nowDatetimeInChina() }),
        ...(refundAllocation ? { shippingAmount: refundAllocation.shippingAmount } : {}),
      });
      const nextOrder = { ...captureOrderSalesAmount(currentOrder, nowDatetimeInChina()), payments: [...currentPayments, payment] };
      const nextOrders = orders.map((order) => String(order?.id ?? "") === orderId ? nextOrder : order);
      const refundPath = payment.refundMethod === "platform" ? "平台退款冲减" : "账户退款出账";
      const operationLog = createOperationLog(
        req,
        "订单管理",
        "登记退款",
        `订单「${currentOrder.orderNo}」登记${refundPath} ¥${amount.toFixed(2)}，渠道 ${paymentChannelLabel(channel)}，待财务核销`
      );
      const nextState = {
        ...state,
        orders: nextOrders,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await saveOrderEdit(client, stateId, persisted, rows[0].data);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, rows[0].data, visibleNextState, rows[0]?.version, written.rows[0]?.version, { ok: true, order: nextOrder, orders: visibleNextState.orders, operationLog });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "退款登记失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/return-item" && req.method === "POST") {
    let client;
    try {
      const body = await externalizeDataUrls(JSON.parse(await readBody(req)));
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await lockOrderEdit(client, stateId);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");

      const requestedOrderId = String(body.orderId ?? "").trim();
      const stockItemId = String(body.stockItemId ?? "").trim();
      if (!requestedOrderId || !stockItemId) throw new Error("缺少订单或商品信息");

      const { order: currentOrder, orders } = resolveAuthorizedLockedOrderTarget(req, state, requestedOrderId);
      assertOrderBusinessMutationOwner(state, currentOrder, req.auth.account);
      const orderId = String(currentOrder.id ?? "");
      if (currentOrder.status === "completed") throw new Error("已完成订单不能退商品");
      if (currentOrder.status === "cancelled") throw new Error("已取消订单不能退商品");

      const currentItems = Array.isArray(currentOrder.items) ? currentOrder.items : [];
      const returningItem = currentItems.find((item) => String(item?.stockItemId ?? "") === stockItemId);
      if (!returningItem) throw new Error("该商品已不在订单中，请刷新后重试");

      const activeShipment = (Array.isArray(state.shipments) ? state.shipments : []).find((shipment) =>
        String(shipment?.orderId ?? "") === orderId &&
        shipmentBlocksOrderItemRemoval(shipment) &&
        Array.isArray(shipment?.itemStockIds) &&
        shipment.itemStockIds.some((id) => String(id ?? "") === stockItemId)
      );
      if (activeShipment) throw new Error("该商品已出库或已发货，不能按未发货商品退款");

      let refundRecord = null;
      if (body.refund && typeof body.refund === "object") {
        assertShippingPaymentMetadataUnchanged({}, body.refund, { partial: true });
        const refundMethod = usesOrderCashier(currentOrder)
          ? resolveOrderCashierMethod(state.systemSettings, currentOrder, { paymentMethodId: body.refund.paymentMethodId }) : null;
        const channel = refundMethod?.channel || normalizePaymentChannel(currentOrder.paymentChannel);
        const account = refundMethod?.account || String(currentOrder.paymentAccount ?? "").trim() ||
          configuredPaymentMethod(state.systemSettings, currentOrder.paymentMethodId || channel)?.account || "";
        if (!channel || !account) throw new Error("该订单的付款方式尚未配置收款账户，请联系管理员处理");
        refundRecord = normalizePaymentRecord({
          ...body.refund,
          paymentMethodId: refundMethod?.paymentMethodId || currentOrder.paymentMethodId,
          paymentMethodName: refundMethod?.paymentMethodName || currentOrder.paymentMethodName || paymentChannelLabel(channel),
          channel,
          account,
          externalTransactionNo: "",
          verificationStatus: "pending",
          recordSource: "order",
          refundMethod: refundMethodForChannel(channel),
          recordedBy: operator,
          ...refundMetadataForOrder(currentOrder, state.shipments, {
            time: body.refund.time || nowDatetimeInChina(), stage: "before_shipment", stockItemIds: [stockItemId],
          }),
        });
        if (refundRecord.type !== "refund") throw new Error("退商品只能写入退款记录");
        if (refundRecord.amount <= 0.005) refundRecord = null;
        else {
          const allocation = validateOrderRefundAllocation(currentOrder, refundRecord.amount);
          if (allocation) refundRecord.shippingAmount = allocation.shippingAmount;
        }
      }
      if (refundRecord) {
        requireOrderPermissionForAuth(req, "create");
        const currentPayments = Array.isArray(currentOrder.payments) ? currentOrder.payments : [];
        if (currentPayments.some((payment) => String(payment?.id ?? "") === refundRecord.id)) {
          throw new Error("退款记录已存在，请刷新后重试");
        }
      }

      const logId = uid("log");
      const changedAt = new Date().toISOString();
      const nextOrder = {
        ...captureOrderSalesAmount(currentOrder, nowDatetimeInChina()),
        items: currentItems.filter((item) => String(item?.stockItemId ?? "") !== stockItemId),
        orderItemHistory: appendOrderItemHistory(state, currentOrder, {
          id: logId, time: changedAt, kind: "return", stockItemIds: [stockItemId], refundAmount: refundRecord?.amount,
        }),
        payments: refundRecord
          ? [...(Array.isArray(currentOrder.payments) ? currentOrder.payments : []), refundRecord]
          : (Array.isArray(currentOrder.payments) ? currentOrder.payments : []),
      };
      const returnVoucher = currentOrder.voucher && nextOrder.items.length === 0;
      if (returnVoucher) {
        await releaseOrderVoucher(client, stateId, currentOrder, req.auth.account.id, "return_all");
        nextOrder.discount = Number((currentOrder.discount - currentOrder.voucher.amount).toFixed(2));
        delete nextOrder.voucher;
      }
      const nextOrders = orders.map((order) => String(order?.id ?? "") === orderId ? nextOrder : order);
      const nextStock = setStockSoldForOrders(state, nextOrders);
      const product = (Array.isArray(state.products) ? state.products : [])
        .find((item) => String(item?.id ?? "") === String(returningItem?.productId ?? ""));
      const operationLog = {
        id: logId,
        time: changedAt,
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: `订单「${currentOrder.orderNo}」退商品「${product?.name ?? returningItem.productId ?? stockItemId}」${returnVoucher ? `，退回抵扣券 ¥${currentOrder.voucher.amount}` : ""}${refundRecord ? `，退款 ¥${refundRecord.amount.toFixed(2)}` : ""}`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        stock: nextStock,
        ...orderReleaseHistoryPatch(req, state, { orders: nextOrders, stock: nextStock }, "order_return_item", operationLog.time),
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await saveOrderEdit(client, stateId, persisted, state);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, state, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        order: nextOrder,
        orders: visibleNextState.orders,
        stock: visibleNextState.stock,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "退商品失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/complete" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data, revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");

      const requestedOrderId = String(body.orderId ?? "").trim();
      const { order: currentOrder, orders } = resolveAuthorizedLockedOrderTarget(req, state, requestedOrderId);
      assertOrderBusinessMutationOwner(state, currentOrder, req.auth.account);
      const orderId = String(currentOrder.id ?? "");
      for (const shipment of (state.shipments ?? []).filter(item => String(item.orderId) === orderId)) {
        if (shipment.fulfillmentCorrection) assertFulfillmentCorrectionAllowsProgress(shipment);
      }
      if (currentOrder.status === "completed") {
        await client?.query("ROLLBACK");
        const visibleState = siteVisibilityFilteredState(state, req.auth?.account);
        sendJson(req, res, 200, {
          ok: true,
          order: currentOrder,
          orders: visibleState.orders,
          inventoryProjection: visibleState.inventoryProjection,
        });
        return;
      }
      if (currentOrder.status === "cancelled") throw new Error("已取消订单不能标记完成");
      validateOrderShippingFeesRecorded(currentOrder, state.shipments);
      validateOrderCanComplete(currentOrder, state.shipments);

      const nextOrder = { ...currentOrder, status: "completed", loyaltyCompletedAt: new Date().toISOString() };
      const nextOrders = orders.map((order) => String(order?.id ?? "") === orderId ? nextOrder : order);
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: `订单「${currentOrder.orderNo}」标记完成`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version", [stateId, JSON.stringify(persisted)]);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, state, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        order: nextOrder,
        orders: visibleNextState.orders,
        inventoryProjection: visibleNextState.inventoryProjection,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.completionFinancial ? { completionFinancial: error.completionFinancial } : {}),
        error: clientErrorText(error) || "完成订单失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/delete" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req));
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data, revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "delete");
      const requestedOrderId = String(body.orderId ?? "").trim();
      const { order, orders } = resolveAuthorizedLockedOrderTarget(req, state, requestedOrderId);
      assertOrderBusinessMutationOwner(state, order, req.auth.account);
      const orderId = String(order.id ?? "");
      if (Array.isArray(order.paymentCorrections) && order.paymentCorrections.length > 0) throw httpError(409, "该订单留有资金撤销或更正记录，必须保留以供核对，不能删除", "PAYMENT_CORRECTION_AUDIT_RETAINED");
      if (Array.isArray(order.payments) && order.payments.length > 0) throw new Error("该订单已有收款记录，不能删除");
      await assertNoPendingStoredValueOrder(client, stateId, orderId);
      if ((state.shipments ?? []).some((shipment) => String(shipment.orderId) === orderId && shipment.transferDispatch)) {
        throw httpError(409, "订单包含在途直接出库记录，请先取消出库；已签收的发货记录不能删除");
      }
      if (order.status === "completed" || (state.shipments ?? []).some((shipment) =>
        String(shipment.orderId) === orderId && shipment.status !== "preparing")) {
        throw httpError(409, "订单已有出库记录，请先通过取消出库核对实物回缸后再删除；已完成或已签收订单不能删除", "SHIPMENT_CANCEL_REVIEW_REQUIRED");
      }

      await releaseOrderVoucher(client, stateId, order, req.auth.account.id, "delete");
      const nextOrders = orders.filter((item) => String(item?.id ?? "") !== orderId);
      const nextShipments = (Array.isArray(state.shipments) ? state.shipments : [])
        .filter((shipment) => String(shipment?.orderId ?? "") !== orderId);
      const nextStock = setStockSoldForOrders({ ...state, shipments: nextShipments }, nextOrders, state);
      let nextNotifications = resolveCreditSaleNotifications(
        currentStationNotifications(state),
        orderId,
        "order_deleted",
        operator,
        new Date().toISOString()
      ).notifications;
      if (order.newCustomerApproval?.status === "pending") {
        nextNotifications = resolveNewCustomerApprovalNotifications(nextNotifications, order.newCustomerApproval.requestId, {
          resolution: "rejected", resolvedAt: new Date().toISOString(), resolvedBy: operator,
          resolvedByName: authenticatedOperatorName(req), resolutionNote: "订单已删除，新客提成申请自动关闭",
        }).notifications;
      }
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "删除记录",
        detail: `删除订单「${order.orderNo}」${order.voucher ? `，退回抵扣券 ¥${order.voucher.amount}` : ""}`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        shipments: nextShipments,
        stock: nextStock,
        notifications: nextNotifications,
        ...orderReleaseHistoryPatch(req, state, { orders: nextOrders, stock: nextStock }, "order_delete", operationLog.time),
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version", [stateId, JSON.stringify(persisted)]);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, state, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        orders: visibleNextState.orders,
        shipments: visibleNextState.shipments,
        stock: visibleNextState.stock,
        inventoryProjection: visibleNextState.inventoryProjection,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error),
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/orders/transfer-items" && req.method === "GET") {
    try {
      const orderId = String(url.searchParams.get("orderId") ?? "").trim();
      if (!orderId) throw httpError(400, "缺少订单信息");
      // Only the selected order and shipment inventory identities are read.
      // No customer or finance collections are needed for this safe projection.
      const { rows } = await pool.query(`SELECT data -> 'personnel' AS personnel,
        data -> 'sites' AS sites, data -> 'stock' AS stock, data -> 'products' AS products,
        COALESCE((SELECT jsonb_agg(order_item) FROM jsonb_array_elements(COALESCE(data -> 'orders', '[]'::jsonb)) AS order_item
          WHERE order_item ->> 'id' = $2), '[]'::jsonb) AS transfer_orders,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('status', shipment_item -> 'status', 'itemStockIds', shipment_item -> 'itemStockIds'))
          FROM jsonb_array_elements(COALESCE(data -> 'shipments', '[]'::jsonb)) AS shipment_item), '[]'::jsonb) AS transfer_shipments
        FROM app_state WHERE id = $1`, [stateId, orderId]);
      const row = rows[0] ?? {};
      const state = { ...row, orders: row.transfer_orders ?? [], shipments: row.transfer_shipments ?? [] };
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");
      const { order } = resolveAuthorizedLockedOrderTarget(req, state, orderId);
      const allowed = new Set((order.items ?? []).filter(orderItemKeepsInventory).map((item) => String(item.stockItemId)));
      const blocked = shipmentActiveStockIds(state);
      const eligibleStock = (state.stock ?? []).filter((item) => allowed.has(String(item.id)) && !item.lost && !blocked.has(String(item.id)));
      sendJson(req, res, 200, { ok: true, items: ["completed", "cancelled"].includes(order.status) ? [] :
        stockTransferPoolItems({ ...state, stock: eligibleStock }) }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      sendJson(req, res, error?.statusCode || 400, { ok: false, ...(error?.code ? { code: error.code } : {}), error: clientErrorText(error) },
        { "Cache-Control": "no-store, private" });
    }
    return;
  }

  const pickingPdf = url.pathname === "/api/shipments/picking-slip.pdf";
  const pickingRequest = pickingPdf || url.pathname === "/api/shipments/picking-slip";
  if ((req.method === "GET" && (pickingRequest || url.pathname === "/api/shipping-workbench")) || (pickingPdf && req.method === "POST")) {
    try {
      const shipmentId = url.searchParams.get("shipmentId")?.trim();
      const orderId = pickingRequest ? url.searchParams.get("orderId")?.trim() : undefined;
      if (pickingRequest && (!shipmentId && !orderId || url.searchParams.getAll("shipmentId").length + url.searchParams.getAll("orderId").length !== 1)) {
        throw httpError(400, "请指定一张订单或出库单。", "PICKING_TARGET_INVALID");
      }
      // POST carries temporary print notes. No state mutation, upload, log of
      // the body, or note in the request URL, even on failed downloads.
      let preview;
      if (req.method === "POST") {
        const body = await readBody(req, 1024 * 1024);
        try { preview = JSON.parse(body); }
        catch { throw httpError(400, "出库单格式不正确，请重新加载。", "PICKING_INPUT_INVALID"); }
      }
      const state = normalizePickupShipmentsForState(await readShippingPanel(pool, stateId, shipmentId, pickingPdf, orderId));
      refreshLockedOrderMutationAuth(req, state);
      if (!orderPermissionAllowedForAccount(req.auth.account, "update")) throw httpError(403, "当前账号没有发货操作权限", "SHIPMENT_PERMISSION_REQUIRED");
      const visibleSiteIds = visibleSiteIdsForAccount(req.auth.account, state);
      if (pickingRequest) {
        const { shipment, order } = orderId ? resolveAuthorizedLockedOrderTarget(req, state, orderId)
          : resolveAuthorizedLockedShipmentTarget(req, state, shipmentId);
        // A single pending batch uses the same live item rules. Finished or
        // cancelled slips remain individually viewable as historical records.
        const shipments = orderId || shipment.status === "outbound"
          ? pendingOrderShipments(state, order, shipmentId) : [shipment];
        if (pickingPdf) {
          const notes = preview === undefined ? undefined : pickingNotesForPreview(shipments, preview);
          const { renderPickingSlipPdf } = await import("./shipment-picking-pdf.mjs");
          const buffer = await renderPickingSlipPdf(buildPickingPdfEntries(state, order, shipments, visibleSiteIds, notes));
          if (res.destroyed) return;
          const name = `出库单-${String(order.orderNo || orderId || shipment.id).replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, "_").slice(0, 100)}.pdf`;
          res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": buffer.length,
            "Content-Disposition": `attachment; filename="picking-slip.pdf"; filename*=UTF-8''${encodeURIComponent(name)}`,
            "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" });
          res.end(buffer);
          return;
        }
        const result = orderId ? { entries: pendingPickingPreview(state, order, shipments, visibleSiteIds) }
          : shippingWorkbenchEntry(state, order, shipments[0], visibleSiteIds);
        sendJson(req, res, 200, { ok: true, ...result }, { "Cache-Control": "no-store, private" });
      } else {
        const siteId = String(url.searchParams.get("siteId") ?? "").trim();
        if (siteId && siteId !== ALL_SITE_ID) requireVisibleSiteForAuth(req, state, siteId);
        const status = String(url.searchParams.get("status") || "outbound");
        if (!["outbound", "shipped", "all"].includes(status)) throw httpError(400, "发货状态筛选不正确");
        const rawOffset = Number(url.searchParams.get("offset") || 0), rawLimit = Number(url.searchParams.get("limit") || 30);
        if (!Number.isSafeInteger(rawOffset) || rawOffset < 0 || !Number.isSafeInteger(rawLimit) || rawLimit < 1) throw httpError(400, "分页参数不正确");
        const offset = Math.min(rawOffset, 1000000), limit = Math.min(rawLimit, 50);
        const search = String(url.searchParams.get("search") || url.searchParams.get("q") || "").trim().slice(0, 120).toLocaleLowerCase();
        const matching = [];
        let unavailableCount = 0;
        const lookup = workbenchOrderLookup(state);
        for (const shipment of Array.isArray(state.shipments) ? state.shipments : []) {
          if (!["outbound", "shipped", "delivered", "damaged"].includes(shipment.status)) continue;
          if (status === "outbound" && shipment.status !== "outbound" || status === "shipped" && shipment.status === "outbound") continue;
          let order;
          try { order = lookup(shipment); }
          catch (error) {
            // A malformed historical row must not hide every actionable ticket.
            // Never infer its order or authorize mutations from a duplicate ID.
            if (![404, 409].includes(error?.statusCode)) throw error;
            if (visibleSiteIds.includes(String(shipment.siteId)) && (!siteId || siteId === ALL_SITE_ID || String(shipment.siteId) === siteId)) unavailableCount += 1;
            continue;
          }
          if (!visibleSiteIds.includes(String(order.siteId)) || siteId && siteId !== ALL_SITE_ID && String(order.siteId) !== siteId) continue;
          if (["cancelled", "completed"].includes(order.status) && shipment.status === "outbound") continue;
          if (!search) {
            matching.push({ order, shipment });
            continue;
          }
          const entry = shippingWorkbenchEntry(state, order, shipment, visibleSiteIds);
          const haystack = [order.orderNo, shipment.carrier, shipment.trackingNo, ...entry.pickingSlip.items.flatMap(item => [item.fishCode, item.productName, item.location])].join(" ").toLocaleLowerCase();
          if (!search || haystack.includes(search)) matching.push(entry);
        }
        matching.sort((a, b) => String(b.shipment.createdAt || b.shipment.outboundDate || "").localeCompare(String(a.shipment.createdAt || a.shipment.outboundDate || "")) || String(a.shipment.id).localeCompare(String(b.shipment.id)));
        const items = matching.slice(offset, offset + limit).map(entry => search ? entry
          : shippingWorkbenchEntry(state, entry.order, entry.shipment, visibleSiteIds));
        const hasMore = offset + items.length < matching.length;
        sendJson(req, res, 200, { ok: true, items, total: matching.length, offset, limit, hasMore, nextOffset: hasMore ? offset + items.length : null,
          warnings: unavailableCount ? [{ code: "SHIPMENT_HISTORY_UNAVAILABLE", count: unavailableCount, message: "部分历史发货记录缺少订单或编号重复，已暂不展示，请联系管理员核对" }] : [] }, { "Cache-Control": "no-store, private" });
      }
    } catch (error) {
      sendJson(req, res, error?.statusCode || 400, { ok: false, ...(error?.code ? { code: error.code } : {}), error: clientErrorText(error) }, { "Cache-Control": "no-store, private" });
    }
    return;
  }

  if (url.pathname === "/api/shipments/packing-proof" && req.method === "POST") {
    let client;
    try {
      const body = await externalizeDataUrls(JSON.parse(await readBody(req) || "{}"));
      client = await pool.connect();
      const result = await updateLockedAppState(client, stateId, async rawState => {
        const state = normalizePickupShipmentsForState(rawState);
        refreshLockedOrderMutationAuth(req, state);
        if (!orderPermissionAllowedForAccount(req.auth.account, "update")) throw httpError(403, "当前账号没有发货操作权限", "SHIPMENT_PERMISSION_REQUIRED");
        const { shipment, shipments, order } = resolveAuthorizedLockedShipmentTarget(req, state, body.shipmentId);
        if (shipment.status !== "outbound" || ["completed", "cancelled"].includes(order.status)) throw httpError(409, "只有待发货的出库单可以保存打包凭证", "PACKING_STATUS_CONFLICT");
        const packingProof = normalizePackingMedia(body.packingProof ?? shipment.packingProof ?? [], "打包照片");
        const packingVideos = normalizePackingMedia(body.packingVideos ?? shipment.packingVideos ?? [], "自提视频");
        const oldProof = shipment.packingProof ?? [], oldVideos = shipment.packingVideos ?? [];
        const same = stableJson(packingProof) === stableJson(oldProof) && stableJson(packingVideos) === stableJson(oldVideos);
        if (!same && (stableJson(body.expectedPackingProof) !== stableJson(oldProof) || stableJson(body.expectedPackingVideos ?? []) !== stableJson(oldVideos))) {
          throw httpError(409, "其他人已更新打包凭证，请刷新后继续，已上传文件不会覆盖", "PACKING_PROOF_CONFLICT");
        }
        await assertUploadedPackingMedia(packingProof, packingVideos);
        if (same) return { nextState: state, shipment, idempotent: true };
        const updatedShipment = { ...shipment, packingWorkflowVersion: 1, packingProof, packingVideos, packingProofUpdatedAt: nowDatetimeInChina(),
          packingProofUpdatedBy: authenticatedOperator(req), packingProofUpdatedByName: authenticatedOperatorName(req) };
        const operationLog = createOperationLog(req, "订单管理", "修改记录", `订单「${order.orderNo}」保存打包凭证：照片 ${packingProof.length} 张、视频 ${packingVideos.length} 个`);
        return { nextState: { ...state, shipments: shipments.map(item => String(item.id) === String(shipment.id) ? updatedShipment : item),
          operationLogs: pushOperationLog(state.operationLogs, operationLog) }, shipment: updatedShipment, operationLog };
      }, "packing");
      sendJson(req, res, 200, { ok: true, shipment: result.shipment, ...(result.idempotent ? { idempotent: true } : {}), ...(result.operationLog ? { operationLog: result.operationLog } : {}) });
    } catch (error) {
      sendJson(req, res, error?.statusCode || 400, { ok: false, ...(error?.code ? { code: error.code } : {}), error: clientErrorText(error) || "保存打包凭证失败" });
    } finally { client?.release(); }
    return;
  }

  if (url.pathname === "/api/shipments/outbound" && req.method === "POST") {
    let client;
    try {
      const body = await externalizeDataUrls(JSON.parse(await readBody(req)));
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await lockOrderEdit(client, stateId, "fulfillment");
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");
      const shipments = Array.isArray(state.shipments) ? state.shipments : [];
      const requestedOrderId = String(body.orderId ?? "").trim();
      const { order, orders } = resolveAuthorizedLockedOrderTarget(req, state, requestedOrderId);
      const orderId = String(order.id ?? "");
      if (order.status === "completed" || order.status === "cancelled") throw new Error("该订单当前状态不能出库");
      const shipmentId = resolveCreateRecordId({
        records: shipments,
        requestedId: body.id,
        createId: () => uid("ship"),
        label: "发货单",
        conflictCode: "SHIPMENT_ID_CONFLICT",
      });
      const selectedItemIds = Array.isArray(body.selectedItemIds)
        ? body.selectedItemIds.map((id) => String(id ?? "").trim()).filter(Boolean)
        : [];
      if (selectedItemIds.length === 0) throw new Error("请选择要出库的商品");
      if (new Set(selectedItemIds).size !== selectedItemIds.length) throw new Error("同一条鱼不能重复出库");
      const orderItemIds = new Set((Array.isArray(order.items) ? order.items : [])
        .filter(orderItemKeepsInventory)
        .map((item) => String(item?.stockItemId ?? ""))
        .filter(Boolean));
      const notInOrderIds = selectedItemIds.filter((id) => !orderItemIds.has(id));
      if (notInOrderIds.length > 0) throw new Error("所选商品不属于当前订单，请刷新后重试");
      const blockedShipmentIds = shipmentActiveStockIds(state);
      const duplicatedShipmentIds = selectedItemIds.filter((id) => blockedShipmentIds.has(id));
      if (duplicatedShipmentIds.length > 0) throw new Error("所选商品已经出库或发货，请刷新后重试");
      const transferDispatchPlan = planStockTransferDispatch(state, selectedItemIds, body.transferDispatch, {
        visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, state),
      });
      const transferDispatchIds = new Set((transferDispatchPlan?.items ?? []).map((item) => String(item.id)));
      const shippedIds = shippedOutStockIds(state);
      for (const stockId of selectedItemIds) {
        if (transferDispatchIds.has(stockId)) {
          if (shippedIds.has(stockId)) throw httpError(409, "所选在途鱼已出库，请刷新后重试");
          continue;
        }
        const { stock: stockItem } = resolveOrderFulfillmentStock(state, stockId, {
          visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, state),
          expectedLocation: expectedOrderFulfillmentLocation(body, stockId),
        });
        if (!isPhysicallyInTank(stockItem, shippedIds)) throw new Error("所选商品已不在缸内，不能出库");
        if (stockItem.lost) throw new Error("已损耗商品不能出库，请先从订单中删除");
      }

      const shipMethod = body.shipMethod === "pickup" ? "pickup" : "express";
      const requiredShipMethod = requiredShipMethodForOrderSource(order.source);
      if (requiredShipMethod === "pickup" && shipMethod !== "pickup") {
        throw new Error("线下自提订单不需要快递发货，请使用上门自取");
      }
      if (requiredShipMethod === "express" && shipMethod !== "express") {
        throw new Error("只有线下自提订单可以使用上门自取，当前订单只能物流发货");
      }
      const carrier = shipMethod === "express"
        ? resolveShippingCarrier(state.systemSettings, body.carrier)
        : "上门自取";
      const shipDate = String(body.shipDate ?? "").trim();
      if (!shipDate) throw new Error("请选择出库日期");
      const isPickup = shipMethod === "pickup";
      const shippingFeeMode = normalizeShippingFeeMode(order.shippingFeeMode, order.source);
      const actualShippingFee = isPickup || shippingFeeMode === "collect"
        ? 0
        : normalizeOutboundActualShippingFee(body.actualShippingFee, shippingFeeMode);
      const createdAt = nowDatetimeInChina();
      let shipment = {
        id: shipmentId,
        siteId: normalizeSiteId(order.siteId),
        orderId: order.id,
        createdAt,
        outboundDate: shipDate,
        shipDate,
        carrier,
        trackingNo: "",
        status: "outbound",
        packingWorkflowVersion: 1,
        packingProof: [],
        packingVideos: [],
        notes: String(body.notes ?? ""),
        shipMethod,
        actualShippingFee,
        itemStockIds: selectedItemIds,
        ...(transferDispatchPlan ? { transferDispatch: {
          siteId: transferDispatchPlan.siteId,
          items: transferDispatchPlan.items.map((item) => ({ stockItemId: String(item.id), transferId: stockTransferId(item) })),
        } } : {}),
      };
      shipment.pickingSlip = buildPickingSlip(state, order, shipment, { operator, operatorName: authenticatedOperatorName(req), transferDispatchPlan });
      assertActiveShipmentInventoryAssignment(shipment, {
        orders,
        stock: state.stock,
      });
      const paymentGate = shipmentPaymentGateForOrder(order, [
        ...shipments,
        shipment,
      ]);
      if (!paymentGate.canShip) {
        const blocked = await commitShipmentPaymentBlock(client, req, state, order, paymentGate);
        sendJson(req, res, 409, {
          ok: false,
          code: "CREDIT_SALE_CONFIRMATION_REQUIRED",
          ...blocked,
        });
        return;
      }
      shipment = paymentEvidenceShipmentSnapshot(shipment, order, calcAmountDueForOrder(order, [...shipments, shipment]), "outbound", createdAt);
      const nextShipments = [...shipments, shipment];
      const nextOrders = orders.map((item) =>
        String(item?.id ?? "") === order.id
          ? { ...item, status: item.status === "damaged" ? "damaged" : "shipped" }
          : item
      );
      const nextNotifications = resolveShipmentGateNotifications(
        currentStationNotifications(state),
        order.id,
        paymentGate,
        operator
      );
      const transferChanges = applyStockTransferDispatch(state, transferDispatchPlan, {
        shipmentId, orderId, operator, now: new Date().toISOString(), date: createdAt, createId: () => uid("bio"),
      });
      if (transferDispatchPlan) {
        await recordTransferOutcomes(client, stateId, transferChanges.stock.filter(item =>
          item.tankTransfer?.shipmentId === shipmentId && item.tankTransfer?.status === "dispatched"));
      }
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: isPickup
          ? `订单「${order.orderNo}」自提出库 ${selectedItemIds.length} 条商品，等待打包前视频及确认自提`
          : `订单「${order.orderNo}」出库 ${selectedItemIds.length} 条商品${transferDispatchPlan ? `，其中在途直接出库 ${transferDispatchPlan.items.length} 条，实际发货场地「${transferDispatchPlan.siteName}」（未入缸）` : ""}`,
      };
      const treatmentLifecycle = reconcileOffTankTreatmentLifecycle(state, {
        ...state,
        orders: nextOrders,
        shipments: nextShipments,
        ...transferChanges,
        notifications: nextNotifications,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      }, { operator, createId: uid, date: nowDatetimeInChina(), shippedIds: shippedOutStockIds({ ...state, shipments: nextShipments, orders: nextOrders }) });
      const nextState = treatmentLifecycle.state;
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await saveFulfillmentEdit(client, stateId, persisted, rows[0].data);
      const dispatched = new Set(selectedItemIds);
      const exitedFish = (state.stock ?? []).filter(item => dispatched.has(item.id))
        .map(item => ({ stockItemId: item.id, siteId: normalizeSiteId(item.siteId) }));
      await stopFishWorkForMutation(client, stateId, exitedFish, "outbound", createdAt);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, rows[0].data, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        shipment,
        orders: visibleNextState.orders,
        shipments: visibleNextState.shipments,
        stock: visibleNextState.stock,
        inventoryProjection: visibleNextState.inventoryProjection,
        bioRecordUpdates: sanitizedMaintenanceDeltaForAuth(nextState, { bioRecordUpdates: treatmentLifecycle.bioRecords }, req.auth?.account).bioRecordUpdates,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error),
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/shipments/actual-shipping-fee" && req.method === "POST") {
    let client;
    try {
      let body;
      try {
        body = JSON.parse(await readBody(req) || "{}");
      } catch {
        throw new ShipmentActualShippingFeeError("请求 JSON 格式不正确");
      }
      client = await pool.connect();
      const result = await updateLockedAppState(client, stateId, async (state) => {
        refreshLockedOrderMutationAuth(req, state);
        const planned = planActualShippingFeeUpdate({
          state,
          request: body,
          hasOrderUpdatePermission: orderPermissionAllowedForAccount(req.auth?.account, "update"),
          visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, state),
        });
        const previousFee = Number(planned.shipment.actualShippingFee ?? 0);
        const operationLog = createOperationLog(
          req,
          "订单管理",
          "修改记录",
          `订单「${planned.order.orderNo || planned.order.id}」发货单「${planned.updatedShipment.id}」实际运费 ¥${previousFee.toFixed(2)} → ¥${planned.updatedShipment.actualShippingFee.toFixed(2)}`
        );
        return {
          nextState: await commissionStateForMutation(client, state, {
            ...state,
            shipments: planned.shipments,
            operationLogs: pushOperationLog(state.operationLogs, operationLog),
          }),
          shipment: planned.updatedShipment,
          operationLog,
        };
      }, "fulfillment");
      sendJson(req, res, 200, {
        ok: true,
        shipment: result.shipment,
        operationLog: result.operationLog,
      });
    } catch (error) {
      const knownError = error instanceof ShipmentActualShippingFeeError;
      if (!knownError) console.error("Failed to save actual shipping fee:", diagnosticCode(error));
      sendJson(req, res, knownError ? error.statusCode : 500, {
        ok: false,
        ...(knownError && error.code ? { code: error.code } : {}),
        error: knownError ? clientErrorText(error) : "补录实际运费失败，请稍后重试",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/shipments/confirm" && req.method === "POST") {
    let client;
    try {
      const rawBody = JSON.parse(await readBody(req) || "{}");
      const body = await externalizeDataUrls(rawBody);
      const operator = authenticatedOperator(req);
      const requestedShipmentId = String(body.shipmentId ?? "").trim();
      if (!requestedShipmentId) throw new Error("缺少发货单信息，请刷新后重试");

      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await lockOrderEdit(client, stateId, "fulfillment");
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");

      const { shipment, shipments, order, orders } = resolveAuthorizedLockedShipmentTarget(req, state, requestedShipmentId);
      const shipmentId = String(shipment.id ?? "");
      assertFulfillmentCorrectionAllowsProgress(shipment, "shipped");
      const packingProof = normalizePackingMedia(body.packingProof ?? shipment.packingProof ?? [], "打包照片");
      const packingVideos = normalizePackingMedia(body.packingVideos ?? shipment.packingVideos ?? [], "自提视频");
      const changesPackingMedia = stableJson(packingProof) !== stableJson(shipment.packingProof ?? []) ||
        stableJson(packingVideos) !== stableJson(shipment.packingVideos ?? []);
      if (changesPackingMedia && (!Object.hasOwn(body, "expectedPackingProof") || !Object.hasOwn(body, "expectedPackingVideos"))) {
        throw httpError(409, "请先保存打包凭证，刷新核对后再确认发货", "PACKING_PROOF_CONFLICT");
      }
      if ((Object.hasOwn(body, "expectedPackingProof") && stableJson(body.expectedPackingProof) !== stableJson(shipment.packingProof ?? [])) ||
          (Object.hasOwn(body, "expectedPackingVideos") && stableJson(body.expectedPackingVideos) !== stableJson(shipment.packingVideos ?? []))) {
        throw httpError(409, "打包凭证已被更新，请刷新核对后重新确认发货", "PACKING_PROOF_CONFLICT");
      }
      if (["shipped", "delivered"].includes(shipment.status) &&
          stableJson(packingProof) === stableJson(shipment.packingProof ?? []) && stableJson(packingVideos) === stableJson(shipment.packingVideos ?? [])) {
        await client?.query("ROLLBACK");
        const visible = siteVisibilityFilteredState(state, req.auth.account);
        sendJson(req, res, 200, { ok: true, idempotent: true, shipment, orders: visible.orders, shipments: visible.shipments });
        return;
      }
      assertPackingMediaCount(shipment, packingProof, packingVideos);
      await assertUploadedPackingMedia(packingProof, packingVideos);
      assertStockIdsNotInTransfer(state, shipment.itemStockIds, "发货单包含移缸在途的鱼，不能确认发货");
      if (shipment.status !== "outbound") throw new Error("只有已出库的发货单可以确认发货");

      if (order.status === "completed") throw new Error("已完成订单不能再确认发货");
      if (order.status === "cancelled") throw new Error("已取消订单不能再确认发货");

      const paymentGate = shipmentPaymentGateForOrder(order, shipments);
      if (!paymentGate.canShip) {
        const blocked = await commitShipmentPaymentBlock(client, req, state, order, paymentGate);
        sendJson(req, res, 409, {
          ok: false,
          code: "CREDIT_SALE_CONFIRMATION_REQUIRED",
          ...blocked,
        });
        return;
      }

      const now = nowDatetimeInChina();
      const shipMethod = shipment.shipMethod === "pickup" ? "pickup" : "express";
      const updatedShipment = paymentEvidenceShipmentSnapshot({
        ...shipment,
        status: shipMethod === "pickup" ? "delivered" : "shipped",
        packingProof,
        packingVideos,
        ...(shipMethod === "pickup" ? { deliveredAt: now } : {}),
        packingProofUpdatedAt: now,
        packingProofUpdatedBy: operator,
        packingProofUpdatedByName: authenticatedOperatorName(req),
        shippedAt: shipment.fulfillmentCorrection ? shipment.shippedAt || now : now,
        shipDate: shipment.fulfillmentCorrection ? shipment.shipDate || todayInChina() : todayInChina(),
        actualShippingFee: shipMethod === "pickup" ? 0 : shipment.actualShippingFee,
      }, order, calcAmountDueForOrder(order, shipments), "confirm", now);
      const nextShipments = shipments.map((item) =>
        String(item?.id ?? "") === shipmentId ? updatedShipment : item
      );
      const nextOrders = orders.map((item) =>
        String(item?.id ?? "") === String(order.id ?? "") &&
        item.status !== "cancelled" &&
        item.status !== "completed" &&
        item.status !== "damaged"
          ? { ...item, status: "shipped" }
          : item
      );
      const nextNotifications = resolveShipmentGateNotifications(
        currentStationNotifications(state),
        order.id,
        paymentGate,
        operator
      );
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: `订单「${order.orderNo}」确认发货 ${Array.isArray(shipment.itemStockIds) ? shipment.itemStockIds.length : 0} 条商品`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        shipments: nextShipments,
        notifications: nextNotifications,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await saveFulfillmentEdit(client, stateId, persisted, rows[0].data);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, rows[0].data, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        shipment: updatedShipment,
        orders: visibleNextState.orders,
        shipments: visibleNextState.shipments,
        inventoryProjection: visibleNextState.inventoryProjection,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "确认发货失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/shipments/deliver" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await lockOrderEdit(client, stateId, "fulfillment");
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");

      const requestedShipmentId = String(body.shipmentId ?? "").trim();
      const { shipment, shipments, order, orders } = resolveAuthorizedLockedShipmentTarget(req, state, requestedShipmentId);
      const shipmentId = String(shipment.id ?? "");
      assertStockIdsNotInTransfer(state, shipment.itemStockIds, "发货单包含移缸在途的鱼，不能确认签收");
      assertFulfillmentCorrectionAllowsProgress(shipment);
      if (order.status === "completed") throw new Error("已完成订单不能再确认签收");
      if (order.status === "cancelled") throw new Error("已取消订单不能再确认签收");
      if (shipment.status === "damaged") {
        throw httpError(409, "这批鱼已登记报损，请刷新查看处理记录，不能再确认正常签收。", "SHIPMENT_RECEIPT_CHANGED");
      }
      if (shipment.status === "delivered") {
        await client?.query("ROLLBACK");
        const visibleState = siteVisibilityFilteredState(state, req.auth?.account);
        sendJson(req, res, 200, {
          ok: true,
          shipment,
          orders: visibleState.orders,
          shipments: visibleState.shipments,
        });
        return;
      }
      if (shipment.status === "outbound") throw httpError(409, "请先上传打包凭证并确认发货或自提", "SHIPMENT_CONFIRM_DEDICATED_REQUIRED");
      const nextShipment = {
        ...shipment,
        status: "delivered",
        deliveredAt: shipment.deliveredAt || nowDatetimeInChina(),
      };
      validateShipmentPatchTransition(shipment, nextShipment);

      const nextShipments = shipments.map((item) => String(item?.id ?? "") === shipmentId ? nextShipment : item);
      const nextOrders = orders.map((item) =>
        String(item?.id ?? "") === String(order.id ?? "")
          ? { ...item, status: item.status === "damaged" ? "damaged" : "shipped" }
          : item
      );
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: `订单「${order.orderNo}」确认签收`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        shipments: nextShipments,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = nextState;
      const written = await saveFulfillmentEdit(client, stateId, persisted, rows[0].data);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, rows[0].data, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        shipment: nextShipment,
        orders: visibleNextState.orders,
        shipments: visibleNextState.shipments,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "确认签收失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/shipments/damage" && req.method === "POST") {
    let client;
    try {
      const rawBody = JSON.parse(await readBody(req) || "{}");
      const body = await externalizeDataUrls(rawBody);
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data, revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      refreshLockedOrderMutationAuth(req, state);
      requireOrderPermissionForAuth(req, "update");

      const requestedShipmentId = String(body.shipmentId ?? "").trim();
      const resolution = String(body.resolution ?? "").trim();
      if (!["refund", "reship"].includes(resolution)) throw new Error("发货报损必须选择退款或补发处理方式");
      const { shipment, shipments, order, orders } = resolveAuthorizedLockedShipmentTarget(req, state, requestedShipmentId);
      assertOrderBusinessMutationOwner(state, order, req.auth.account);
      const shipmentId = String(shipment.id ?? "");
      if (shipment.shipMethod === "pickup") throw new Error("上门自取订单不可报损");
      if (!shipmentHasActuallyShipped(shipment)) {
        throw new Error("发货单尚未确认发货，不能报损退款或补发");
      }
      if (order.status === "completed") throw new Error("已完成订单不能再报损");
      if (order.status === "cancelled") throw new Error("已取消订单不能再报损");
      // A shipment has a single receivable adjustment. Replacing it with a
      // later refund or reship would silently change what the cashier sees.
      // Keep the existing ability to record separate replacement fish.
      if (shipment.status === "damaged" && shipment.damageResolution === "refund") {
        throw httpError(409, "这批鱼已登记报损退款，请刷新查看处理记录，勿重复提交。", "SHIPMENT_REFUND_RECORDED");
      }
      if (body.expectedShipmentStatus !== undefined && body.expectedShipmentStatus !== shipment.status) {
        throw httpError(409, "这批鱼的收货状态已变化，请刷新核对后再处理。", "SHIPMENT_RECEIPT_CHANGED");
      }

      const shippedItemIds = (Array.isArray(shipment.itemStockIds) ? shipment.itemStockIds : [])
        .map((id) => String(id ?? "").trim())
        .filter(Boolean);
      const shippedItemIdSet = new Set(shippedItemIds);
      const orderItems = Array.isArray(order.items) ? order.items : [];
      let nextShipment = {
        ...shipment,
        status: "damaged",
        damageResolution: resolution,
        damagedAt: nowDatetimeInChina(),
        notes: String(body.notes ?? shipment.notes ?? ""),
      };
      let nextOrder = captureOrderSalesAmount(order, nowDatetimeInChina());
      let nextStock = Array.isArray(state.stock) ? state.stock : [];

      if (resolution === "refund") {
        const damagedItemStockIds = Array.isArray(body.damagedItemStockIds)
          ? body.damagedItemStockIds.map((id) => String(id ?? "").trim()).filter(Boolean)
          : [];
        if (damagedItemStockIds.length === 0) throw new Error("请选择实际需要退款的商品");
        if (new Set(damagedItemStockIds).size !== damagedItemStockIds.length) throw new Error("同一条商品不能重复报损");
        if (damagedItemStockIds.some((id) => !shippedItemIdSet.has(id))) {
          throw new Error("报损商品不属于当前发货单，请刷新后重试");
        }
        if (damagedItemStockIds.some(id => !orderItems.some(item => String(item.stockItemId) === id && !item.inventoryRemovedAt))) {
          throw httpError(409, "所选鱼已补发或已从订单移除，请刷新核对。", "SHIPMENT_RECEIPT_CHANGED");
        }
        const refundAmount = normalizeMoney(body.refundAmount, "Damage refund amount");
        if (refundAmount <= 0.005) throw new Error("请输入有效待退款金额");
        const selectedSubtotal = orderItems
          .filter((item) => damagedItemStockIds.includes(String(item?.stockItemId ?? "")))
          .reduce((sum, item) => sum + Number(item?.price ?? 0), 0);
        const maxRefund = selectedSubtotal;
        if (refundAmount > maxRefund + 0.005) {
          throw new Error(`应收调减金额不能超过已选商品售价 ¥${maxRefund.toFixed(2)}`);
        }
        nextShipment = {
          ...nextShipment,
          damageItemStockIds: damagedItemStockIds,
          damageAmount: refundAmount,
          damageRefundAmount: refundAmount,
          damageProof: Array.isArray(body.proof) ? body.proof.map((item) => String(item ?? "")).filter(Boolean) : [],
        };
        nextOrder = { ...nextOrder, status: "damaged" };
      } else {
        const replacements = normalizeDamageReplacementSelection(body.replacements, shippedItemIds);
        if (replacements.some(replacement => !orderItems.some(item =>
          String(item?.stockItemId ?? "") === replacement.originalStockItemId && !item.inventoryRemovedAt))) {
          throw new Error("原鱼已办理补发或不在当前订单中，请刷新后重试，不能重复补发");
        }
        const replacementMap = new Map(replacements.map((item) => [
          item.originalStockItemId,
          item.replacementStockItemId,
        ]));
        const replacementIds = [...replacementMap.values()];
        const blockedShipmentIds = shipmentActiveStockIds(state, shipment.id);
        const shippedIds = shippedOutStockIds(state);
        for (const replacementStockItemId of replacementIds) {
          const stockItem = nextStock.find((item) => String(item?.id ?? "") === replacementStockItemId);
          if (!stockItem) throw new Error("补发库存不存在，请刷新后重试");
          if (stockItem.sold) throw new Error("补发库存已被订单占用，请刷新后重试");
          if (stockItem.lost) throw new Error("已损耗商品不能补发");
          if (blockedShipmentIds.has(replacementStockItemId)) throw new Error("补发库存已经出库或发货，请刷新后重试");
          if (!isPhysicallyInTank(stockItem, shippedIds)) throw new Error("补发库存已不在缸内，不能补发");
          resolveOrderFulfillmentStock(state, replacementStockItemId, {
            visibleSiteIds: visibleSiteIdsForAccount(req.auth.account, state),
            expectedLocation: expectedOrderFulfillmentLocation(body, replacementStockItemId),
          });
        }
        const damageReplacements = snapshotDamageReplacements({
          replacements: [...replacementMap.entries()].map(([originalStockItemId, replacementStockItemId]) => ({
            originalStockItemId,
            replacementStockItemId,
          })),
          stock: nextStock,
          products: state.products,
          tankGroups: state.tankGroups,
        }).map(replacement => ({
          ...replacement,
          originalSaleSiteId: orderItems.find(item => item.stockItemId === replacement.originalStockItemId)?.saleSiteId || normalizeSiteId(order.siteId),
        }));
        if (damageReplacements.some(item => item.replacementSalePrice == null || !Number.isFinite(Number(item.replacementSalePrice)) || Number(item.replacementSalePrice) < 0)) {
          throw new Error("补发鱼缺少有效售价，请先核对商品或单鱼定价");
        }
        nextShipment = {
          ...nextShipment,
          damageItemStockIds: [...replacementMap.keys()],
          damageAmount: Number(orderItems
            .filter((item) => replacementMap.has(String(item?.stockItemId ?? "")))
            .reduce((sum, item) => sum + Number(item?.price ?? 0), 0)
            .toFixed(2)),
          damageReplacements,
        };
        nextStock = nextStock.map((stockItem) =>
          replacementIds.includes(String(stockItem?.id ?? ""))
            ? { ...stockItem, sold: true }
            : stockItem
        );
        nextOrder = {
          ...nextOrder,
          status: "shipped",
          items: orderItems.map((orderItem) => {
            const replacementStockItemId = replacementMap.get(String(orderItem?.stockItemId ?? ""));
            if (!replacementStockItemId) return orderItem;
            const replacementStock = nextStock.find((stockItem) => String(stockItem?.id ?? "") === replacementStockItemId);
            return {
              ...orderItem,
              saleStockItemId: orderItem.saleStockItemId || orderItem.stockItemId,
              stockItemId: replacementStockItemId,
              productId: replacementStock?.productId ?? orderItem.productId,
              fishCode: String(replacementStock?.code ?? "").trim() || undefined,
            };
          }),
        };
      }

      const eventReplacements = resolution === "reship" ? nextShipment.damageReplacements : [];
      nextShipment.damageEvents = appendShipmentDamageEvent(shipment, {
        id: uid("damage-event"), time: nextShipment.damagedAt, resolution,
        replacements: eventReplacements,
        ...(resolution === "reship" ? { replacementSaleAmount: Number(eventReplacements
          .reduce((sum, item) => sum + Number(item.replacementSalePrice), 0).toFixed(2)) } : {}),
      });
      validateShipmentPatchTransition(shipment, nextShipment);
      const nextShipments = shipments.map((item) => String(item?.id ?? "") === shipmentId ? nextShipment : item);
      const nextOrders = orders.map((item) => String(item?.id ?? "") === String(order.id ?? "") ? nextOrder : item);
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: resolution === "refund"
          ? `订单「${order.orderNo}」登记发货报损退款，订单应收调减 ¥${Number(nextShipment.damageRefundAmount ?? 0).toFixed(2)}，待财务核销`
          : `订单「${order.orderNo}」发货报损，补发关系：${(nextShipment.damageReplacements ?? []).map((item) =>
              `${item.originalProductName || "原鱼"}${item.originalFishCode ? `(${item.originalFishCode})` : ""}` +
              ` → ${item.replacementProductName || "补发鱼"}${item.replacementFishCode ? `(${item.replacementFishCode})` : ""}`
            ).join("、")}`,
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        shipments: nextShipments,
        stock: nextStock,
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version", [stateId, JSON.stringify(persisted)]);
      await client.query("COMMIT");
      const visibleNextState = siteVisibilityFilteredState(persisted, req.auth?.account);
      sendOrderMutation(req, res, state, visibleNextState, rows[0]?.version, written.rows[0]?.version, {
        ok: true,
        shipment: nextShipment,
        order: nextOrder,
        orders: visibleNextState.orders,
        shipments: visibleNextState.shipments,
        stock: visibleNextState.stock,
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "发货报损失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/shipments/fulfillment-correction" && ["GET", "POST"].includes(req.method)) {
    const client = await pool.connect();
    try {
      const body = req.method === "POST" ? JSON.parse(await readBody(req) || "{}") : null;
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = rows[0]?.data ?? {};
      const actor = refreshLockedMutationAuth(req, state, { code: "FULFILLMENT_CORRECTION_ACCOUNT_CHANGED" });
      if (actor.accessRole !== "admin") throw httpError(403, "仅管理员可以更正履约核对记录", "FULFILLMENT_CORRECTION_ADMIN_REQUIRED");
      const shipmentId = body?.shipmentId ?? url.searchParams.get("shipmentId");
      resolveAuthorizedLockedShipmentTarget(req, state, shipmentId);
      if (req.method === "GET") {
        const detail = shipmentFulfillmentCorrectionDetail(state, shipmentId, actor);
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, ...detail });
      } else {
        const result = applyShipmentFulfillmentCorrection(state, body, actor, { now: new Date(), createId: uid });
        // Deliberately bypass financial/commission mutations and state normalizers.
        await client.query(`UPDATE app_state SET data = jsonb_set(jsonb_set(data,
          '{shipments}', $2::jsonb, true), '{operationLogs}', $3::jsonb, true), updated_at = now() WHERE id = $1`,
        [stateId, JSON.stringify(result.state.shipments), JSON.stringify(result.state.operationLogs)]);
        await client.query("COMMIT");
        const visible = siteVisibilityFilteredState(result.state, actor);
        sendJson(req, res, 200, { ok: true, shipment: result.shipment, shipments: visible.shipments, operationLog: result.operationLog });
      }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, { ok: false, ...(error?.code ? { code: error.code } : {}), error: clientErrorText(error) || "履约核对记录保存失败" });
    } finally { client.release(); }
    return;
  }

  if (url.pathname === "/api/shipments/cancel-preview" && req.method === "GET") {
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const state = normalizePickupShipmentsForState(await readCancellationPanel(client, stateId));
      refreshLockedOrderMutationAuth(req, state);
      requireModulePermissionForAuth(req, "orders", "update");
      const { shipment, order } = resolveAuthorizedLockedShipmentTarget(req, state, url.searchParams.get("shipmentId"));
      assertOrderBusinessMutationOwner(state, order, req.auth.account);
      const bioRecords = await readCancellationHistory(client, stateId, state, shipment);
      const preview = shipmentCancellationReview({ ...state, bioRecords }, shipment, order, {
        visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, state), reviewer: authenticatedOperator(req),
      });
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, ...preview });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, { ok: false,
        ...(error?.code ? { code: error.code } : {}), error: clientErrorText(error) || "取消出库核对信息加载失败" });
    } finally { client.release(); }
    return;
  }

  if (url.pathname === "/api/shipments/cancel" && req.method === "POST") {
    let client;
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const operator = authenticatedOperator(req);
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data, revision::text AS version FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      await loadHistory(client, stateId, state);
      refreshLockedOrderMutationAuth(req, state);
      requireModulePermissionForAuth(req, "orders", "update");

      const requestedShipmentId = String(body.shipmentId ?? "").trim();
      const { shipment, shipments, order, orders } = resolveAuthorizedLockedShipmentTarget(req, state, requestedShipmentId);
      assertOrderBusinessMutationOwner(state, order, req.auth.account);
      const shipmentId = String(shipment.id ?? "");
      if (shipment.status !== "outbound" && shipment.status !== "shipped") {
        throw new Error("只有已出库或运输中的发货单可以取消");
      }

      if (order.status === "completed") throw new Error("已完成订单不能取消发货");

      const cancelledAt = new Date().toISOString();
      const auditId = uid("shipment-cancel-audit");
      const cancellationOptions = {
        visibleSiteIds: visibleSiteIdsForAccount(req.auth?.account, state), reviewer: operator, operator,
        now: cancelledAt, date: nowDatetimeInChina(), createId: () => uid("bio"),
      };
      const cancellation = applyShipmentCancellationReturns(state, shipment, order, body, cancellationOptions);
      const transferRestoration = restoreCancelledTransferDispatch({ ...state,
        stock: cancellation.stock, bioRecords: cancellation.bioRecords }, shipment, {
        ...cancellationOptions,
      });
      if (shipment.transferDispatch) {
        const restoredIds = new Set(shipment.transferDispatch.items.map(item => item.transferId));
        await recordTransferOutcomes(client, stateId, transferRestoration.stock.filter(item => restoredIds.has(item.tankTransfer?.id)));
      }

      const nextShipments = shipments.filter((item) => String(item?.id ?? "") !== shipmentId);
      const remainingActiveShipments = nextShipments.filter((item) =>
        String(item?.orderId ?? "") === String(order.id ?? "") && countsAsCompletionShipment(item)
      );
      const nextOrders = orders.map((item) => {
        if (String(item?.id ?? "") !== String(order.id ?? "")) return item;
        const status = ["completed", "cancelled", "damaged"].includes(item.status)
          ? item.status : remainingActiveShipments.length > 0 ? "shipped" : "pending";
        return { ...item, status, orderItemHistory: appendOrderItemHistory(state, order, {
          id: auditId, time: cancelledAt, kind: "cancel_outbound", stockItemIds: shipment.itemStockIds ?? [],
        }) };
      });
      const nextStock = setStockSoldForOrders({ ...state, stock: transferRestoration.stock, shipments: nextShipments }, nextOrders, state);
      const mergedBatchIds = new Set(cancellation.auditItems.filter((item) => item.duplicateBefore)
        .map((item) => String(item.duplicateBefore.batchId)));
      const nextBatches = (Array.isArray(state.batches) ? state.batches : []).map((batch) =>
        mergedBatchIds.has(String(batch.id)) ? {
          ...batch,
          ...batchStockCounts(batch, nextStock),
        } : batch);
      const operationLog = {
        id: uid("log"),
        time: new Date().toISOString(),
        operator,
        module: "订单管理",
        action: "修改记录",
        detail: `订单「${order.orderNo}」取消出库/发货 ${Array.isArray(shipment.itemStockIds) ? shipment.itemStockIds.length : 0} 条商品，已逐条核对实物去向${cancellation.mergedCount ? `，合并重复补录 ${cancellation.mergedCount} 条` : ""}${shipment.transferDispatch ? "，直接出库的鱼已恢复移缸在途（未入缸）" : ""}`,
      };
      const cancellationAudit = {
        id: auditId, shipmentId, orderId: String(order.id), orderNo: order.orderNo,
        siteId: shipment.siteId || order.siteId, cancelledAt, cancelledBy: operator,
        cancelledByName: authenticatedOperatorName(req), confirmedPhysicalReturn: true,
        shipmentBefore: shipment, orderBefore: order,
        orderAfter: nextOrders.find((item) => String(item.id) === String(order.id)),
        items: [
          ...cancellation.auditItems.map((item) => ({ ...item,
            after: nextStock.find((stockItem) => String(stockItem.id) === item.stockItemId) })),
          ...(shipment.transferDispatch?.items ?? []).map((item) => ({
            stockItemId: String(item.stockItemId), restoreTransfer: true,
            originalBefore: (state.stock ?? []).find((stockItem) => String(stockItem.id) === String(item.stockItemId)),
            after: nextStock.find((stockItem) => String(stockItem.id) === String(item.stockItemId)),
          })),
        ],
      };
      const nextState = {
        ...state,
        orders: nextOrders,
        shipments: nextShipments,
        stock: nextStock,
        batches: nextBatches,
        bioRecords: transferRestoration.bioRecords,
        notifications: soldFishConditionNotifications({ state: { ...state, orders: nextOrders }, before: state.stock,
          after: nextStock, account: req.auth.account, eventId: operationLog.id, changedAt: operationLog.time }).notifications,
        stockStatusHistory: [
          ...cancellation.stockStatusHistory,
          ...stockStatusChanges({ before: state.stock, after: nextStock.filter((item) =>
            cancellation.auditItems.some((entry) => entry.stockItemId === String(item.id))),
          account: req.auth.account, source: "shipment_cancel_merge", changedAt: cancelledAt }),
        ],
        ...(cancellation.publicCatalogPolicy ? { publicCatalogPolicy: cancellation.publicCatalogPolicy } : {}),
        shipmentCancellationAudits: [...(Array.isArray(state.shipmentCancellationAudits) ? state.shipmentCancellationAudits : []), cancellationAudit],
        operationLogs: pushOperationLog(state.operationLogs, operationLog),
      };
      const persisted = await commissionStateForMutation(client, state, nextState);
      const written = await client.query("UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version",
        [stateId, JSON.stringify(await splitHistory(client, stateId, state, persisted))]);
      await client.query("COMMIT");
      // Only the explicitly negotiated reply is compact. History is loaded per
      // fish in the UI, and legacy record IDs are not necessarily unique. Replace
      // just the affected fish's history (including any merged-away IDs).
      const compact = req.headers["x-fishroom-order-reply"] === "changes-v1";
      const historyIds = new Set(cancellationAudit.items.flatMap(item =>
        [item.stockItemId, item.duplicateStockItemId].filter(Boolean)));
      const visibleNextState = siteVisibilityFilteredState(compact ? {
        ...persisted, bioRecords: persisted.bioRecords.filter(record => historyIds.has(String(record.stockItemId ?? "").trim())),
      } : persisted, req.auth?.account);
      const payload = {
        ok: true,
        orders: visibleNextState.orders,
        shipments: visibleNextState.shipments,
        stock: visibleNextState.stock,
        ...(compact ? {
          returnHistory: { stockItemIds: [...historyIds], records: visibleNextState.bioRecords },
          batchUpdates: visibleNextState.batches.filter(batch => mergedBatchIds.has(String(batch.id))),
        } : { batches: visibleNextState.batches, bioRecords: visibleNextState.bioRecords }),
        ...(cancellation.publicCatalogPolicy ? { publicCatalogPolicy: req.auth.account.accessRole === "admin"
          ? cancellation.publicCatalogPolicy
          : { ...cancellation.publicCatalogPolicy, hiddenStockIds: cancellation.publicCatalogPolicy.hiddenStockIds.filter((id) =>
            visibleNextState.stock.some((item) => String(item.id) === String(id))) } } : {}),
        inventoryProjection: visibleNextState.inventoryProjection,
        operationLog,
      };
      if (compact) {
        sendOrderMutation(req, res, { ...state, bioRecords: [] }, visibleNextState, rows[0].version, written.rows[0].version, payload);
      } else {
        sendJson(req, res, 200, payload);
      }
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, error?.statusCode || 400, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "取消出库失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/state/patch" && req.method === "POST") {
    let client = null;
    try {
      const body = await readBody(req, 16 * 1024 * 1024);
	      const parsed = JSON.parse(body);
	      const rawPatch = parsed?.patch && typeof parsed.patch === "object" ? parsed.patch : {};
	      validateStatePatchAuthorization(req, rawPatch);
	      validateStatePatchShapes(rawPatch);
	      if (!Object.keys(rawPatch).length) throw new Error("请提供要保存的内容");
	      if (
	        rawPatch.systemSettings &&
	        typeof rawPatch.systemSettings === "object" &&
	        Object.prototype.hasOwnProperty.call(rawPatch.systemSettings, "orderPackagingFee")
	      ) {
	        const orderPackagingFee = Number(rawPatch.systemSettings.orderPackagingFee);
	        if (!Number.isFinite(orderPackagingFee) || orderPackagingFee < 0 || orderPackagingFee > 100000) {
	          throw new Error("统一包装费必须是 0 至 100000 之间的金额");
	        }
	        rawPatch.systemSettings = {
	          ...rawPatch.systemSettings,
	          orderPackagingFee: Number(orderPackagingFee.toFixed(2)),
	        };
	      }
	      if (
	        rawPatch.systemSettings &&
	        typeof rawPatch.systemSettings === "object" &&
	        Object.prototype.hasOwnProperty.call(rawPatch.systemSettings, "shippingCarriers")
	      ) {
	        rawPatch.systemSettings = {
	          ...rawPatch.systemSettings,
	          shippingCarriers: validateShippingCarrierSettings(rawPatch.systemSettings.shippingCarriers),
	        };
	      }
	      const basePatch = parsed?.basePatch && typeof parsed.basePatch === "object" ? parsed.basePatch : {};
	      validateStatePatchShapes(basePatch);
	      if (Array.isArray(rawPatch.products)) {
	        rawPatch.products = rawPatch.products.map(withoutLegacyProductVisibility);
	      }
	      if (Array.isArray(basePatch.products)) {
	        basePatch.products = basePatch.products.map(withoutLegacyProductVisibility);
	      }
	      if (Array.isArray(parsed?.operationLogs) && parsed.operationLogs.length > 0) {
	        throw new Error("操作日志只能由服务端生成");
	      }
	      if (Array.isArray(rawPatch.customers)) await miniMemberships.ensureSchema(miniProgramAuth.ensureSchema);
	      client = await pool.connect();
	      await client.query("BEGIN");
          const projectedKeys = planGenericStatePatchReadKeys(Object.keys(rawPatch));
          // A queued request can outlive an account or a permission change.
          // Always check the account on the locked snapshot, even for settings.
          if (!projectedKeys.includes("personnel")) projectedKeys.push("personnel");
          if (detachedHistory) await client.query("SELECT id FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
	      const batchEditEvidence = Object.hasOwn(rawPatch, "batches");
	      const { rows } = await client.query(
          `SELECT fields.*${batchEditEvidence ? `, ${BATCH_RECEIVED_IDS_SQL}` : ""}
           ${stateProjection(projectedKeys)} FOR UPDATE OF app_state`,
          [stateId]
        );
        if (!rows[0]) throw new Error("系统状态不存在");
	      const persistedCurrent = Object.fromEntries(projectedKeys.map((key) => [key, rows[0][key]]));
	      const current = normalizePickupShipmentsForState(persistedCurrent);
          if (batchEditEvidence) current.batchEditLocks = Array.isArray(rows[0].batch_received_ids) ? rows[0].batch_received_ids : [];
          if (Object.hasOwn(rawPatch, "orders") || Object.hasOwn(rawPatch, "shipments") || Object.hasOwn(rawPatch, "batches")) {
            refreshLockedOrderMutationAuth(req, current);
          } else {
            refreshLockedMutationAuth(req, current, Object.hasOwn(rawPatch, "publicCatalogPolicy")
              ? { code: "PUBLIC_CATALOG_ACCOUNT_CHANGED" } : {});
          }
          validateStatePatchAuthorization(req, rawPatch);
	      if (projectedKeys.includes("products") && Array.isArray(current.products)) {
	        current.products = current.products.map(withoutLegacyProductVisibility);
	      }
	      if (projectedKeys.includes("publicCatalogPolicy")) {
	        current.publicCatalogPolicy = normalizePublicCatalogPolicy(current.publicCatalogPolicy);
	      }
	      if (Object.prototype.hasOwnProperty.call(rawPatch, "publicCatalogPolicy")) {
	        requireAdminForAuth(req, "仅管理员可以管理鱼单展示");
	        if (!Object.prototype.hasOwnProperty.call(basePatch, "publicCatalogPolicy") ||
	            stableJson(normalizePublicCatalogPolicy(basePatch.publicCatalogPolicy)) !== stableJson(current.publicCatalogPolicy)) {
	          const error = new Error("鱼单展示设置已被其他管理员修改，请刷新后重试");
	          error.statusCode = 409;
	          error.code = "PUBLIC_CATALOG_POLICY_CONFLICT";
	          throw error;
	        }
	        rawPatch.publicCatalogPolicy = validatePublicCatalogPolicyWrite(rawPatch.publicCatalogPolicy, {
	          products: current.products,
	          species: current.species,
	          stock: current.stock,
	        });
	      }
	      if (Array.isArray(rawPatch.shipments)) {
	        const currentShipments = new Map((Array.isArray(current.shipments) ? current.shipments : [])
	          .map((shipment) => [String(shipment?.id ?? ""), shipment]));
	        const orders = new Map((Array.isArray(current.orders) ? current.orders : [])
	          .map((order) => [String(order?.id ?? ""), order]));
	        rawPatch.shipments = rawPatch.shipments.map((shipment) => {
	          const previous = currentShipments.get(String(shipment?.id ?? ""));
	          if (previous && stableJson(previous) === stableJson(shipment)) return shipment;
	          if (shipment?.shipMethod === "pickup") return { ...shipment, actualShippingFee: 0 };
	          const order = orders.get(String(shipment?.orderId ?? ""));
	          const mode = normalizeShippingFeeMode(order?.shippingFeeMode, order?.source);
	          if (mode === "collect") return { ...shipment, actualShippingFee: 0 };
	          const actualShippingFee = shipment?.status === "preparing"
	            ? normalizeOutboundActualShippingFee(shipment?.actualShippingFee, "prepaid")
	            : normalizeOutboundActualShippingFee(shipment?.actualShippingFee, mode);
	          return { ...shipment, actualShippingFee };
	        });
	      }
          if (rawPatch.systemSettings) {
            if (Object.hasOwn(rawPatch.systemSettings, "waterQualityParameters")) {
              const checkedParameters = validateWaterQualityParameters(rawPatch.systemSettings.waterQualityParameters);
              if (stableJson(normalizeWaterQualityParameters(current.systemSettings?.waterQualityParameters)) !== stableJson(checkedParameters)) {
                throw httpError(409, "水质参数配置必须通过水质配置专用入口修改", "WATER_QUALITY_SETTINGS_DEDICATED_REQUIRED");
              }
            }
            // Generic settings use object replacement. Always retain these
            // dedicated/server-owned fields, including for older clients that
            // omit them or have not learned the one-time migration marker.
            rawPatch.systemSettings = { ...rawPatch.systemSettings };
            for (const key of ["waterQualityParameters", "waterQualityCatalogVersion"]) {
              if (Object.hasOwn(current.systemSettings ?? {}, key)) {
                rawPatch.systemSettings[key] = current.systemSettings[key];
              } else {
                delete rawPatch.systemSettings[key];
              }
            }
          }
	      const validationState = buildStatePatch(current, rawPatch, basePatch, [], req);

          if (Object.prototype.hasOwnProperty.call(rawPatch, "products")) {
            const beforeProducts = new Map((current.products ?? []).map((product) => [String(product.id), product]));
            const afterProducts = Array.isArray(validationState.products) ? validationState.products : [];
            if (afterProducts.length !== beforeProducts.size || afterProducts.some((product) => {
              const before = beforeProducts.get(String(product.id));
              return !before || Number(before.defaultPrice) !== Number(product.defaultPrice);
            })) {
              throw httpError(409, "商品新增、删除或默认价修改必须通过商品管理专用接口，请刷新后重试");
            }
          }

	      validateStatePatchActions(req, current, validationState, Object.keys(rawPatch));
	      validateOrderStatePatch(req, current, validationState, Object.keys(rawPatch));
	      validateReferenceIntegrity(current, validationState, Object.keys(rawPatch));
          if (Array.isArray(rawPatch.customers)) {
            if (rawPatch.customers.some(item => item && ["storedValue", "balanceFen", "storedValueBalance", "isStoredValueMember"]
              .some(key => Object.hasOwn(item, key)))) {
              throw httpError(400, "储值信息请通过客户档案中的储值入口管理", "STORED_VALUE_SEPARATE");
            }
            assertCustomerProfileBaseline(current.customers, basePatch.customers, validationState.customers);
            const removedCustomers = deletedIdsByKey(current.customers, validationState.customers);
            if (await hasStoredValueHistory(client, stateId, removedCustomers)) {
              throw httpError(409, "客户已有储值记录，不能删除档案", "CUSTOMER_HAS_STORED_VALUE");
            }
            // An unused, mistakenly created archive can still be removed. Order,
            // membership, point and transfer history all protect their customer.
            if (removedCustomers.length) await client.query(
              `DELETE FROM customer_service_owners o WHERE state_id=$1 AND customer_id=ANY($2::text[])
                 AND source='created' AND (owner_id=$3 OR $4::boolean)
                 AND NOT EXISTS (SELECT 1 FROM customer_service_requests r
                   WHERE r.state_id=o.state_id AND r.customer_id=o.customer_id)`,
              [stateId, removedCustomers, req.auth.account.id, req.auth.account.accessRole === "admin"]);
            if (removedCustomers.length && (await client.query(
              `SELECT 1 FROM customer_service_owners WHERE state_id=$1 AND customer_id=ANY($2::text[])
               UNION ALL SELECT 1 FROM customer_service_requests WHERE state_id=$1 AND customer_id=ANY($2::text[]) LIMIT 1`, [stateId, removedCustomers]
            )).rowCount) {
              throw httpError(409, "该客户已有客服归属记录，不能删除", "CUSTOMER_HAS_SERVICE_OWNER");
            }
            if (await miniMemberships.hasCustomerLink(client, removedCustomers) || await miniMemberships.hasGifts(client, removedCustomers)) {
              throw httpError(409, "该客户已关联小程序会员或有积分赠送、申请记录，不能删除", "CUSTOMER_HAS_MINI_MEMBERSHIP");
            }
          }
          assertPurchaseBatchCostingPatch(current, validationState, Object.keys(rawPatch), req.auth?.account);
          assertGenericReceivingStockPatch(current, validationState, Object.keys(rawPatch));
	      validateGenericStatePatchSiteScope(req, current, validationState, Object.keys(rawPatch));
	      const patch = await externalizeDataUrls(rawPatch);
	      if (Object.prototype.hasOwnProperty.call(patch, "batches") && Array.isArray(patch.batches)) {
	        patch.batches = preserveBatchCreationTimes(current.batches, patch.batches);
	      }
	      const stateWithoutLogs = buildStatePatch(current, patch, basePatch, [], req);
	      if (Array.isArray(stateWithoutLogs.products)) {
	        stateWithoutLogs.products = stateWithoutLogs.products.map(withoutLegacyProductVisibility);
	      }
	      if (Object.keys(patch).some((key) => key === "products" || key === "species")) {
	        stateWithoutLogs.publicCatalogPolicy = prunePublicCatalogPolicyReferences(
	          stateWithoutLogs.publicCatalogPolicy,
	          { products: stateWithoutLogs.products, species: stateWithoutLogs.species, stock: stateWithoutLogs.stock }
	        );
	      }
	      const appliedOperationLogs = statePatchOperationLogs(req, current, stateWithoutLogs, Object.keys(patch));
	      // Audit history is deliberately not selected into Node for every small
	      // generic edit. Append the new server-generated entries in PostgreSQL
	      // below, while keeping the in-memory candidate limited to validation
	      // dependencies and actually patched fields.
	      const treatmentLifecycle = Object.keys(patch).some(key => key === "orders" || key === "shipments")
            ? reconcileOffTankTreatmentLifecycle(current, stateWithoutLogs, {
                operator: authenticatedOperator(req), createId: uid, date: nowDatetimeInChina(), shippedIds: shippedOutStockIds(stateWithoutLogs),
              }) : { state: stateWithoutLogs, bioRecords: [] };
          const nextState = { ...treatmentLifecycle.state };
          // History is not loaded for generic patches; append only server events.
          delete nextState.bioRecords;
	      delete nextState.operationLogs;

      const persistedKeys = STATE_KEYS.filter((key) =>
        key !== "operationLogs" &&
        Object.prototype.hasOwnProperty.call(nextState, key) &&
        persistedCurrent[key] !== nextState[key] &&
        stableJson(persistedCurrent[key]) !== stableJson(nextState[key])
      );
      if (persistedKeys.length > 0 || appliedOperationLogs.length > 0 || treatmentLifecycle.bioRecords.length > 0) {
        if (persistedKeys.includes("customers")) {
          const previous = mapRecordsById(current.customers);
          const added = nextState.customers.filter(customer => !previous.has(customer.id));
          await bindCreatedCustomers(client, stateId, current, added, req.auth.account);
        }
        // Build only the modified keys before overlaying them on the locked row.
        // Nested jsonb_set(data, ...) would copy the full history for every key.
        let dataExpression = "'{}'::jsonb";
        const updateValues = [stateId];
        let ledgerState;
        if (persistedKeys.some((key) => ["orders", "shipments", "customers", "personnel"].includes(key))) {
          const commissionKeys = ["orders", "shipments", "personnel", "customers", "notifications", "commissionLedgerV1"];
          const more = detachedHistory ? commissionKeys.filter(key => !projectedKeys.includes(key)) : commissionKeys;
          const { rows: commissionRows } = await client.query(`SELECT fields.* ${stateProjection(more)}`, [stateId]);
          const before = { ...Object.fromEntries(commissionKeys.map(key => [key, persistedCurrent[key]])), ...commissionRows[0] };
          const after = { ...before, ...Object.fromEntries(persistedKeys.map((key) => [key, nextState[key]])) };
          const commissionState = await commissionStateForMutation(client, before, after);
          for (const key of ["orders", "notifications"]) {
            if (commissionState[key] !== after[key] && stableJson(commissionState[key]) !== stableJson(after[key])) {
              nextState[key] = commissionState[key];
              if (!persistedKeys.includes(key)) persistedKeys.push(key);
            }
          }
          ledgerState = commissionState.commissionLedgerV1;
          if (!detachedHistory) {
            updateValues.push(JSON.stringify(ledgerState));
            dataExpression = `jsonb_set(${dataExpression}, '{commissionLedgerV1}', $${updateValues.length}::jsonb, true)`;
          }
        }
        if (detachedHistory) {
          const changed = Object.fromEntries(persistedKeys.map(key => [key, nextState[key] ?? null]));
          if (ledgerState !== undefined) changed.commissionLedgerV1 = ledgerState;
          const planned = planLockedPatch(persistedCurrent, changed, new Set([...STATE_KEYS, "notifications", "commissionLedgerV1"]));
          dataExpression = planned.sql;
          updateValues.push(...planned.params);
          await appendHistory(client, stateId, treatmentLifecycle.bioRecords);
        } else {
          for (const key of persistedKeys) {
            updateValues.push(JSON.stringify(nextState[key] ?? null));
            dataExpression = `jsonb_set(${dataExpression}, '{${key}}', $${updateValues.length}::jsonb, true)`;
          }
        }
        if (!detachedHistory && treatmentLifecycle.bioRecords.length > 0) {
          updateValues.push(JSON.stringify(treatmentLifecycle.bioRecords));
          dataExpression = `jsonb_set(${dataExpression}, '{bioRecords}', COALESCE(data -> 'bioRecords', '[]'::jsonb) || $${updateValues.length}::jsonb, true)`;
        }
        if (appliedOperationLogs.length > 0) {
          updateValues.push(JSON.stringify(appliedOperationLogs));
          const operationLogsParameter = `$${updateValues.length}`;
          dataExpression = `jsonb_set(
            ${dataExpression},
            '{operationLogs}',
            COALESCE((
              SELECT jsonb_agg(entry.value ORDER BY entry.ordinality)
              FROM (
                SELECT value, ordinality
                FROM jsonb_array_elements(
                  ${operationLogsParameter}::jsonb || COALESCE(data -> 'operationLogs', '[]'::jsonb)
                ) WITH ORDINALITY
                LIMIT ${MAX_OPERATION_LOGS}
              ) AS entry
            ), '[]'::jsonb),
            true
          )`;
        }
        await client.query(
          `UPDATE app_state
           SET data = data || ${dataExpression}, updated_at = now()
           WHERE id = $1`,
          updateValues
        );
      }
      await client.query("COMMIT");
      const projectionChanged = Object.keys(patch).some((key) => key === "orders" || key === "shipments");
      sendJson(req, res, 200, {
        ok: true,
        appliedOperationLogs,
        ...(projectionChanged ? { inventoryProjection: inventoryProjectionForResponse(nextState, req) } : {}),
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "保存失败，请刷新后重试",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/approvals/stock" && req.method === "POST") {
    let client;
    try {
      requireAdminForAuth(req);
      const body = JSON.parse(await readBody(req) || "{}");
      const compactResponse = body.responseMode === "compact";
      const requestId = String(body.requestId ?? "").trim();
      const decision = body.decision === "approve" ? "approved" : body.decision === "reject" ? "rejected" : "";
      const note = String(body.note ?? "").trim().slice(0, 500);
      if (!requestId || !decision) throw new Error("请选择有效的审批操作");
      if (decision === "rejected" && !note) {
        const error = new Error("驳回库存审批时请填写处理说明");
        error.code = "STOCK_APPROVAL_REJECTION_NOTE_REQUIRED";
        throw error;
      }

      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
      const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
      refreshLockedMutationAuth(req, state, { code: "STOCK_APPROVAL_ACCOUNT_CHANGED" });
      requireAdminForAuth(req);
      const requests = currentApprovalRequests(state);
      const approvalRequest = requests.find((request) => String(request?.id ?? "") === requestId);
      if (!approvalRequest) throw new Error("审批记录不存在，请刷新后重试");
      if (approvalRequest.status !== "pending") throw new Error("该审批已由其他管理员处理");
      if (approvalRequest.type !== "stock_change") throw new Error("不支持的审批类型");

      const resolvedAt = new Date().toISOString();
      const resolvedBy = authenticatedOperator(req);
      const resolvedByName = authenticatedOperatorName(req);
      let mutation = null;
      let stateAfterMutation = state;
      if (decision === "approved") {
        const payload = approvalRequest.payload && typeof approvalRequest.payload === "object"
          ? approvalRequest.payload
          : {};
        const approvalReview = stockApprovalReviewDetails(approvalRequest, state);
        if (!approvalReview.reviewComplete) {
          const error = new Error("库存审批明细不完整或无法安全重建，请填写原因后驳回并让发起人重新提交");
          error.statusCode = 409;
          error.code = "STOCK_APPROVAL_REVIEW_INCOMPLETE";
          throw error;
        }
        assertStockMutationExpectation(state, payload);
        const creatorUsername = String(approvalRequest.createdBy ?? "").trim();
        const creatorMatches = (Array.isArray(state.personnel) ? state.personnel : []).filter((person) =>
          String(person?.username ?? "").trim() === creatorUsername
        );
        if (creatorMatches.length !== 1 || isPersonnelResigned(creatorMatches[0]) ||
            !isPersonnelAccountEnabled(creatorMatches[0])) {
          const error = new Error("申请人的账号已停用、离职或身份不唯一，请驳回该申请");
          error.statusCode = 409;
          error.code = "STOCK_APPROVAL_CREATOR_INACTIVE";
          throw error;
        }
        const creator = creatorMatches[0];
        const expectedOperations = Object.values(payload.expectedOperations ?? {});
        for (const action of ["create", "update", "delete"]) {
          if (expectedOperations.includes(action) && !hasModulePermission(creator, "stockIn", action)) {
            const error = new Error("申请人的库存权限已被撤销，请驳回该申请");
            error.statusCode = 409;
            error.code = "STOCK_APPROVAL_PERMISSION_REVOKED";
            throw error;
          }
        }
        const approvalSiteId = String(approvalRequest.siteId ?? "").trim();
        if (!approvalSiteId || approvalSiteId !== String(payload.siteId ?? "").trim() ||
            (Array.isArray(state.sites) ? state.sites : []).filter((site) =>
              String(site?.id ?? "").trim() === approvalSiteId
            ).length !== 1) {
          const error = new Error("审批关联的场地已变化或不存在，请驳回后重新提交");
          error.statusCode = 409;
          error.code = "STOCK_APPROVAL_SITE_STALE";
          throw error;
        }
        const creatorVisibleSiteIds = visibleSiteIdsForAccount(creator, state);
        if (!creatorVisibleSiteIds.includes(approvalSiteId)) {
          const error = new Error("申请人已无权操作该场地，请驳回该申请");
          error.statusCode = 409;
          error.code = "STOCK_APPROVAL_SITE_REVOKED";
          throw error;
        }
        mutation = applyStockMutationToState(state, payload, resolvedBy, {
          operationLog: null,
          visibleSiteIds: creatorVisibleSiteIds,
          requireReviewedPricingSnapshot: true,
        });
        stateAfterMutation = {
          ...mutation.nextState,
          stockStatusHistory: [...(Array.isArray(state.stockStatusHistory) ? state.stockStatusHistory : []),
            ...stockStatusChanges({ before: state.stock, after: mutation.stockUpdates,
              account: req.auth.account, source: "stock_approval", changedAt: resolvedAt,
              requestedBy: approvalRequest.createdBy, requestedByName: approvalRequest.createdByName,
            })],
        };
      }

      const actionLabel = approvalRequest.approvalAction === "delete_stock"
        ? "库存删除"
        : approvalRequest.approvalAction === "update_stock"
          ? "库存修改"
        : approvalRequest.approvalAction === "inventory_adjustment"
          ? "盘库调整"
        : approvalRequest.approvalAction === "add_stock_to_old_batch"
          ? "超时批次入库"
          : "库存变更";
      const resolutionLabel = decision === "approved" ? "批准并执行" : "驳回";
      const operationLog = {
        id: uid("log"),
        time: resolvedAt,
        operator: resolvedBy,
        module: "库存明细",
        action: decision === "approved" ? "批准审批" : "驳回审批",
        detail: `${resolutionLabel}${approvalRequest.createdByName || approvalRequest.createdBy}提交的${actionLabel}申请${note ? `；说明：${note}` : ""}`,
      };
      const resolvedRequest = {
        ...approvalRequest,
        status: decision,
        resolvedAt,
        resolvedBy,
        resolvedByName,
        resolutionNote: note,
      };
      const ensuredNotifications = ensureApprovalNotifications(
        currentStationNotifications(stateAfterMutation),
        {
          approvalRequestId: requestId,
          approvalAction: approvalRequest.approvalAction,
          title: approvalRequest.title,
          message: approvalRequest.message,
          siteId: approvalRequest.siteId,
          createdAt: approvalRequest.createdAt,
          createdBy: approvalRequest.createdBy,
          createdByName: approvalRequest.createdByName,
          recipients: activeAdminRecipients(stateAfterMutation),
          requester: {
            username: approvalRequest.createdBy,
            name: approvalRequest.createdByName,
          },
          requesterNotificationId: uid("notice"),
        }
      );
      const resultMessage = `${actionLabel}申请已由 ${resolvedByName} ${resolutionLabel}${note ? `。说明：${note}` : "。"}`;
      const resolvedNotifications = resolveApprovalNotifications(
        ensuredNotifications.notifications,
        requestId,
        {
          resolution: decision,
          resolvedAt,
          resolvedBy,
          resolvedByName,
          resolutionNote: note,
          resultTitle: `${actionLabel}${decision === "approved" ? "已批准" : "已驳回"}`,
          resultMessage,
        }
      );
      const nextState = {
        ...stateAfterMutation,
        approvalRequests: requests.map((request) => request === approvalRequest ? resolvedRequest : request),
        notifications: soldFishConditionNotifications({ state: { ...stateAfterMutation, notifications: resolvedNotifications.notifications },
          before: state.stock, after: mutation?.stockUpdates ?? [], account: req.auth.account,
          eventId: operationLog.id, changedAt: resolvedAt }).notifications,
        operationLogs: pushOperationLog(stateAfterMutation.operationLogs, operationLog),
      };
      await client.query(
        "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
        [stateId, JSON.stringify(await splitHistory(client, stateId, state, nextState))]
      );
      await client.query("COMMIT");
      const mutationDelta = mutation
        ? {
            stockUpserts: mutation.stockUpdates,
            stockDeleteIds: mutation.deleteIds,
            batchUpdates: mutation.batchUpdates,
            orderUpdates: mutation.orderUpdates,
            shipmentUpdates: mutation.shipmentUpdates,
            bioRecordUpdates: mutation.bioRecordUpdates,
          }
        : null;
      sendJson(req, res, 200, {
        ok: true,
        decision,
        message: resultMessage,
        mutation: mutationDelta,
        ...stationNotificationPayloadForAuth(nextState, req, 500),
        ...(!compactResponse && mutation ? {
          stock: mutation.stock,
          batches: mutation.batches,
          orders: mutation.orders,
          shipments: mutation.shipments,
        } : {}),
        operationLog,
      });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: clientErrorText(error) || "库存审批处理失败",
      });
    } finally {
      client?.release();
    }
    return;
  }

  if (url.pathname === "/api/stock/loss-price" && req.method === "POST") {
    let client;
    try {
      if (!isPersonnelAccountEnabled(req.auth?.account) || req.auth?.account?.accessRole !== "admin") {
        throw httpError(403, "仅管理员可以更正死亡鱼的预计价值", "LOSS_PRICE_ADMIN_REQUIRED");
      }
      const body = JSON.parse(await readBody(req, 16 * 1024) || "{}");
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT data -> 'personnel' AS personnel, data -> 'stock' AS stock,
                data -> 'operationLogs' AS "operationLogs"
         FROM app_state WHERE id = $1 FOR UPDATE`, [stateId]
      );
      const state = rows[0] ?? {};
      refreshLockedOrderMutationAuth(req, state);
      if (!isPersonnelAccountEnabled(req.auth?.account) || req.auth?.account?.accessRole !== "admin") {
        throw httpError(403, "仅管理员可以更正死亡鱼的预计价值", "LOSS_PRICE_ADMIN_REQUIRED");
      }
      const change = planLossPriceUpdate(state.stock, body);
      const stockPricingUpdate = lossStockPricingUpdate(change.updated);
      if (change.unchanged) {
        await client.query("COMMIT");
        sendJson(req, res, 200, { ok: true, unchanged: true, stockPricingUpdate }, { "Cache-Control": "no-store, private" });
        return;
      }
      const previousPrice = change.current.basePrice == null ? "未设置" : String(change.current.basePrice);
      const operationLog = createOperationLog(req, "损耗管理", "更正预计价值",
        `死亡鱼「${change.current.code || change.current.id}」（库存 ${change.current.id}）预计价值由 ${previousPrice} 元更正为 ${change.updated.basePrice} 元；仅更正损耗预计价值，不改变订单或款项`);
      const stock = state.stock.map((item) => item === change.current ? change.updated : item);
      // This dedicated path leaves generic pricing guards intact and replaces
      // only the lost item's three pricing fields, never order/payment/ledger state.
      await client.query(
        `UPDATE app_state SET data = jsonb_set(jsonb_set(data, '{stock}', $2::jsonb, true),
           '{operationLogs}', $3::jsonb, true), updated_at = now() WHERE id = $1`,
        [stateId, JSON.stringify(stock), JSON.stringify(pushOperationLog(state.operationLogs, operationLog))]
      );
      await client.query("COMMIT");
      sendJson(req, res, 200, { ok: true, stockPricingUpdate, operationLog }, { "Cache-Control": "no-store, private" });
    } catch (error) {
      await client?.query("ROLLBACK").catch(() => undefined);
      sendJson(req, res, Number(error?.statusCode ?? 400), {
        ok: false, error: clientErrorText(error) || "更正损耗预计价值失败",
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.stockPricingUpdate ? { stockPricingUpdate: error.stockPricingUpdate } : {}),
        ...(error?.currentPricingSnapshot ? { currentPricingSnapshot: error.currentPricingSnapshot } : {}),
      }, { "Cache-Control": "no-store, private" });
    } finally {
      client?.release();
    }
    return;
  }
  if (url.pathname === "/api/stock/transfer-slips" || url.pathname.startsWith("/api/stock/transfer-slips/")) {
    return handleTransferDocuments(req, res, url);
  }

		  if (url.pathname === "/api/stock/transfers" && req.method === "GET") {
		    try {
		      const recent = url.searchParams.get("view") === "recent";
			      // This toolbar polls. Project only the four collections required for
			      // current-account authorization and the redacted transfer pool; never
			      // materialize orders, customers, audit logs, or bio-record media.
			      const { rows } = await pool.query(
			        `SELECT data -> 'sites' AS sites,
			                data -> 'personnel' AS personnel,
			                data -> 'products' AS products,
			                data -> 'stock' AS stock
			                ${recent ? `, COALESCE((
                      SELECT jsonb_agg(transfer_record - 'photos' - 'videos' - 'text')
                      ${detachedHistory ? `FROM (SELECT record AS transfer_record FROM app_bio_records WHERE state_id=$1) AS transfer_rows` : `FROM jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb)) AS transfer_record`}
                      WHERE transfer_record ->> 'sourceType' IN ('stockTransferReceived', 'stockTransferDispatched', 'stockTransferDispatchCancelled')
                        AND COALESCE(transfer_record ->> 'cancelledAt', transfer_record ->> 'dispatchedAt', transfer_record ->> 'receivedAt', '') >= $2
                    ), '[]'::jsonb) AS transfer_records` : ""}
			         FROM app_state
			         WHERE id = $1`,
			        recent ? [stateId, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()] : [stateId]
			      );
			      const state = {
			        sites: Array.isArray(rows[0]?.sites) ? rows[0].sites : [],
			        personnel: Array.isArray(rows[0]?.personnel) ? rows[0].personnel : [],
			        products: Array.isArray(rows[0]?.products) ? rows[0].products : [],
			        stock: Array.isArray(rows[0]?.stock) ? rows[0].stock : [],
			        ...(recent ? { transferRecords: Array.isArray(rows[0]?.transfer_records) ? rows[0].transfer_records : [] } : {}),
			      };
		      refreshLockedMaintenanceMutationAuth(req, state);
		      requireModulePermissionForAuth(req, "daily", "update");
		      const visibleSiteIds = visibleSiteIdsForAccount(req.auth.account, state);
		      sendJson(req, res, 200, {
		        ok: true,
		        items: recent ? recentStockTransferItems(state, { visibleSiteIds }) : stockTransferPoolItems(state, visibleSiteIds),
		      }, { "Cache-Control": "no-store, private" });
		    } catch (error) {
		      sendJson(req, res, Number(error?.statusCode ?? 400), {
		        ok: false,
		        ...(error?.code ? { code: error.code } : {}),
		        error: clientErrorText(error) || "读取移缸在途列表失败",
		      }, { "Cache-Control": "no-store, private" });
		    }
		    return;
		  }

			  if (url.pathname === "/api/stock/save" && req.method === "POST") {
			    try {
			      const rawChange = JSON.parse(await readBody(req) || "{}");
		      if (!rawChange?.expectedOperations || typeof rawChange.expectedOperations !== "object" ||
		          Array.isArray(rawChange.expectedOperations) ||
		          !rawChange?.expectedBefore || typeof rawChange.expectedBefore !== "object" ||
		          Array.isArray(rawChange.expectedBefore)) {
		        const error = new Error("页面版本已更新，请刷新页面后重新操作库存");
		        error.statusCode = 409;
		        error.code = "CLIENT_REFRESH_REQUIRED";
		        throw error;
		      }
		      const rawUpsert = Array.isArray(rawChange?.upsert) ? rawChange.upsert : [];
		      const rawDeleteIds = Array.isArray(rawChange?.deleteIds) ? rawChange.deleteIds : [];
	      const adjustmentContext = rawChange?.adjustmentContext?.kind === "inventory_adjustment"
	        ? {
	            kind: "inventory_adjustment",
	            draftId: String(rawChange.adjustmentContext?.draftId ?? "").trim(),
	            siteId: normalizeSiteId(rawChange.adjustmentContext?.siteId),
	            hasExactSelection: Array.isArray(rawChange.adjustmentContext?.removeStockIds) ||
	              Array.isArray(rawChange.adjustmentContext?.additionStockIds),
	            removeStockIds: [...new Set((Array.isArray(rawChange.adjustmentContext?.removeStockIds)
	              ? rawChange.adjustmentContext.removeStockIds
	              : []).map((id) => String(id ?? "").trim()).filter(Boolean))],
	            additionStockIds: [...new Set((Array.isArray(rawChange.adjustmentContext?.additionStockIds)
	              ? rawChange.adjustmentContext.additionStockIds
	              : []).map((id) => String(id ?? "").trim()).filter(Boolean))],
	            lines: (Array.isArray(rawChange.adjustmentContext?.lines) ? rawChange.adjustmentContext.lines : [])
	              .slice(0, 500)
		              .map((line) => ({
		                subTankId: String(line?.subTankId ?? "").trim(),
		                productId: String(line?.productId ?? "").trim(),
		                batchId: String(line?.batchId ?? "").trim(),
		                direction: line?.direction === "remove" ? "remove" : "add",
		                quantity: Number(line?.quantity ?? 0),
		              }))
		              .filter((line) => line.subTankId && line.productId && line.batchId && Number.isInteger(line.quantity) && line.quantity > 0),
		          }
		        : null;
	      const operator = authenticatedOperator(req);
	      if (rawUpsert.length === 0 && rawDeleteIds.length === 0) {
	        sendJson(req, res, 400, { error: "No stock changes provided" });
	        return;
	      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
	        const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
	        const state = normalizePickupShipmentsForState(rows[0]?.data ?? {});
	        refreshLockedMutationAuth(req, state, { code: "STOCK_ACCOUNT_CHANGED" });
	        const stock = Array.isArray(state.stock) ? state.stock : [];
	        if (rawUpsert.some((item) => !String(item?.id ?? "").trim())) {
	          const error = new Error("库存记录必须包含明确且非空的编号");
	          error.statusCode = 400;
	          error.code = "STOCK_ID_REQUIRED";
	          throw error;
	        }
	        if (rawUpsert.some((item) => !String(item?.siteId ?? "").trim())) {
	          const error = new Error("库存记录必须明确选择场地");
	          error.statusCode = 400;
	          error.code = "STOCK_SITE_REQUIRED";
	          throw error;
	        }
	        const existingIds = new Set(stock.map((item) => String(item?.id ?? "").trim()).filter(Boolean));
	        const rawUpsertIds = rawUpsert.map((item) => String(item?.id ?? "").trim()).filter(Boolean);
          const savedDraft = adjustmentContext
            ? inventoryAdjustmentDraftForUser(state, operator, adjustmentContext.siteId) : null;
          const draftVersion = adjustmentContext && rawChange.adjustmentContext.draftVersion;
          if (adjustmentContext && (draftVersion !== undefined || savedDraft?.version)) {
            if (!adjustmentContext.hasExactSelection || !savedDraft || !draftVersion ||
                savedDraft.siteId !== adjustmentContext.siteId) {
              throw httpError(409, "请重新核对已保存的盘库草稿后提交", "INVENTORY_ADJUSTMENT_DRAFT_CONFLICT");
            }
            checkInventoryDraftVersion(savedDraft, adjustmentContext.draftId, draftVersion);
            // A removal-only submit must not discard other reviewed additions or removals.
            if ((!rawUpsert.length && savedDraft.additions?.length) ||
                stableJson([...rawDeleteIds].sort()) !== stableJson([...(savedDraft.removeStockIds ?? [])].sort())) {
              throw httpError(409, "提交明细与盘库草稿不一致，请重新核对", "INVENTORY_ADJUSTMENT_DRAFT_CONFLICT");
            }
          }
          if (adjustmentContext?.hasExactSelection) {
            if (!adjustmentContext.siteId || adjustmentContext.siteId === ALL_SITE_ID) {
	            throw new Error("盘库调整必须选择具体场地");
	          }
	          if (!visibleSiteIdsForAccount(req.auth?.account, state).includes(adjustmentContext.siteId)) {
	            throw new Error("无权调整该场地库存");
	          }
	          const rawRemovalIds = rawDeleteIds.map((id) => String(id ?? "").trim()).filter(Boolean);
	          if (rawRemovalIds.length !== new Set(rawRemovalIds).size) {
	            throw new Error("盘库减少项存在重复库存，请刷新后重试");
	          }
	          const sameIds = (left, right) => stableJson([...left].sort()) === stableJson([...right].sort());
	          if (!sameIds(rawRemovalIds, adjustmentContext.removeStockIds)) {
	            throw new Error("盘库减少明细与提交内容不一致，请刷新后重试");
	          }
	          if (rawUpsertIds.length !== rawUpsert.length ||
	              rawUpsertIds.length !== new Set(rawUpsertIds).size ||
	              !sameIds(rawUpsertIds, adjustmentContext.additionStockIds)) {
	            throw new Error("盘库增加明细与提交内容不一致，请刷新后重试");
	          }
	          if (rawUpsertIds.some((id) => existingIds.has(id))) {
	            throw new Error("盘库增加项不能修改已有库存，请刷新后重试");
	          }
	          const stockById = new Map(stock.map((item) => [String(item?.id ?? ""), item]));
	          const invalidRemoval = rawRemovalIds.find((id) => {
	            const item = stockById.get(id);
	            return !item || item?.lost || !matchesSite(item, adjustmentContext.siteId);
	          });
	          if (invalidRemoval) throw new Error("所选减少库存已变化，请重新打开盘库工作台核对");
	          const productIds = new Set((Array.isArray(state.products) ? state.products : [])
	            .map((product) => String(product?.id ?? "")).filter(Boolean));
	          const batchIds = new Set((Array.isArray(state.batches) ? state.batches : [])
	            .filter((batch) => matchesSite(batch, adjustmentContext.siteId))
	            .map((batch) => String(batch?.id ?? "")).filter(Boolean));
	          const tankIds = new Set((Array.isArray(state.tankGroups) ? state.tankGroups : [])
	            .filter((group) => matchesSite(group, adjustmentContext.siteId))
	            .flatMap((group) => Array.isArray(group?.subTanks) ? group.subTanks : [])
	            .map((tank) => String(tank?.id ?? "")).filter(Boolean));
	          const invalidAddition = rawUpsert.find((item) =>
	            !matchesSite(item, adjustmentContext.siteId) ||
	            !productIds.has(String(item?.productId ?? "")) ||
	            !batchIds.has(String(item?.batchId ?? "")) ||
	            !tankIds.has(String(item?.subTankId ?? ""))
	          );
	          if (invalidAddition) throw new Error("盘库增加项中的场地、缸位、商品或批次已变化，请重新核对");
	        }
	        const hasCreates = rawUpsert.some((item) => {
	          const requestedId = String(item?.id ?? "").trim();
	          return !requestedId || !existingIds.has(requestedId);
	        });
	        const hasUpdates = rawUpsertIds.some((id) => existingIds.has(id));
          if (hasCreates) {
            const draft = adjustmentContext?.hasExactSelection && savedDraft;
            const draftMatches = draft && draft.id === adjustmentContext.draftId && draft.siteId === adjustmentContext.siteId;
            if (!draftMatches) throw httpError(409, "新增鱼只请先在采购批次登记采购清单，再从批次办理入缸或到货死亡", "BATCH_RECEIVING_REQUIRED");
            const sourceKey = item => stableJson([item.batchId,item.productId,item.subTankId,item.inDate,item.status]);
            const requestedCounts = new Map();
            for (const item of rawUpsert) requestedCounts.set(sourceKey(item), (requestedCounts.get(sourceKey(item)) || 0) + 1);
            const draftCounts = new Map();
            for (const item of Array.isArray(draft.additions) ? draft.additions : []) draftCounts.set(sourceKey(item), (draftCounts.get(sourceKey(item)) || 0) + Number(item.quantity || 0));
            if (stableJson([...requestedCounts].sort()) !== stableJson([...draftCounts].sort()) || stableJson([...rawDeleteIds].sort()) !== stableJson([...(draft.removeStockIds || [])].sort())) throw httpError(409, "盘库调整与已保存的草稿不一致，请保存草稿后重试", "INVENTORY_ADJUSTMENT_DRAFT_CONFLICT");
          }

	        if (rawDeleteIds.length > 0) requireModulePermissionForAuth(req, "stockIn", "delete");
	        if (hasCreates) requireModulePermissionForAuth(req, "stockIn", "create");
	        if (hasUpdates) requireModulePermissionForAuth(req, "stockIn", "update");

	        const externalizedChange = await externalizeDataUrls(rawChange);
	        assertStockMutationExpectation(state, externalizedChange);
	        const mutationVisibleSiteIds = visibleSiteIdsForAccount(req.auth?.account, state);
	        const candidateMutation = applyStockMutationToState(state, externalizedChange, operator, {
            operationLog: null,
            visibleSiteIds: mutationVisibleSiteIds,
          });
	        const effectiveChange = filterEffectiveStockMutation({
	          stock: state.stock,
	          upsertItems: candidateMutation.upsertItems,
	          deleteIds: candidateMutation.deleteIds,
	        });
	        if (effectiveChange.upsertItems.length === 0 && effectiveChange.deleteIds.length === 0) {
	          const error = new Error("库存内容没有发生变化，无需保存或提交审批");
	          error.statusCode = 409;
	          error.code = "NO_STOCK_CHANGES";
	          throw error;
	        }
	        const mutation = effectiveChange.upsertItems.length === candidateMutation.upsertItems.length
	          ? candidateMutation
	          : applyStockMutationToState(state, {
	              upsert: effectiveChange.upsertItems,
	              deleteIds: effectiveChange.deleteIds,
	            }, operator, {
	              operationLog: null,
	              visibleSiteIds: mutationVisibleSiteIds,
	            });
	        const approvalPlan = stockApprovalPlan(state, mutation, req, adjustmentContext);
		        if (approvalPlan) {
	          const recipients = activeAdminRecipients(state);
	          if (recipients.length === 0) throw new Error("当前没有可处理审批的在职管理员");
		          const requests = currentApprovalRequests(state);
		          const duplicateRequest = adjustmentContext ? requests.find((request) => {
		            const submittedAt = Date.parse(String(request?.createdAt ?? ""));
		            return String(request?.requestKey ?? "") === approvalPlan.requestKey &&
		              String(request?.createdBy ?? "") === operator &&
		              Number.isFinite(submittedAt) &&
		              Date.now() - submittedAt <= STOCK_DUPLICATE_CONFIRMATION_WINDOW_MS;
		          }) : null;
		          if (duplicateRequest && rawChange.confirmDuplicate !== true) {
		            await client.query("ROLLBACK");
		            sendJson(req, res, 409, {
		              ok: false,
		              duplicateConfirmationRequired: true,
		              duplicate: {
		                requestId: String(duplicateRequest.id ?? ""),
		                createdAt: String(duplicateRequest.createdAt ?? ""),
		                status: String(duplicateRequest.status ?? "pending"),
		                title: String(duplicateRequest.title ?? approvalPlan.title),
		              },
		              error: "短时间内已提交过相同的库存调整，请确认是否继续",
		            });
		            return;
		          }
		          const existingRequest = requests.find((request) =>
	            request?.status === "pending" &&
	            String(request?.requestKey ?? "") === approvalPlan.requestKey &&
	            String(request?.createdBy ?? "") === operator
	          );
	          const createdAt = new Date().toISOString();
	          const approvalRequest = existingRequest
	            ? {
	                ...existingRequest,
	                stockDetails: existingRequest.stockDetails ?? approvalPlan.stockDetails,
	              }
	            : {
	                id: uid("approval"),
	                type: "stock_change",
	                status: "pending",
	                approvalAction: approvalPlan.approvalAction,
	                title: approvalPlan.title,
	                message: approvalPlan.message,
	                siteId: approvalPlan.siteId,
	                requestKey: approvalPlan.requestKey,
		                payload: approvalPlan.payload,
		                stockDetails: approvalPlan.stockDetails,
		                adjustmentContext,
	                createdAt,
	                createdBy: operator,
	                createdByName: authenticatedOperatorName(req),
	              };
	          const ensured = ensureApprovalNotifications(currentStationNotifications(state), {
	            approvalRequestId: approvalRequest.id,
	            approvalAction: approvalRequest.approvalAction,
	            title: approvalRequest.title,
	            message: approvalRequest.message,
	            siteId: approvalRequest.siteId,
	            createdAt: approvalRequest.createdAt,
	            createdBy: approvalRequest.createdBy,
	            createdByName: approvalRequest.createdByName,
		            recipients,
		            notificationIds: recipients.map(() => uid("notice")),
		            requester: {
		              username: approvalRequest.createdBy,
		              name: approvalRequest.createdByName,
		            },
		            requesterNotificationId: uid("notice"),
		          });
	          const operationLog = existingRequest
	            ? null
	            : {
	                id: uid("log"),
	                time: createdAt,
	                operator,
	                module: "库存明细",
	                action: "提交审批",
	                detail: approvalPlan.message,
	              };
	          const nextRequests = existingRequest
	            ? requests.map((request) => request === existingRequest ? approvalRequest : request)
	            : [approvalRequest, ...requests].slice(0, 2000);
	          const nextState = {
	            ...state,
	            approvalRequests: nextRequests,
		            notifications: ensured.notifications,
		            inventoryAdjustmentDrafts: adjustmentContext?.draftId
		              ? clearInventoryAdjustmentDraft(state, operator, adjustmentContext.draftId, adjustmentContext.siteId)
		              : currentInventoryAdjustmentDrafts(state),
	            operationLogs: operationLog
	              ? pushOperationLog(state.operationLogs, operationLog)
	              : state.operationLogs,
	          };
	          await client.query(
	            "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
	            [stateId, JSON.stringify(nextState)]
	          );
	          await client.query("COMMIT");
	          sendJson(req, res, 200, {
	            ok: true,
	            pendingApproval: true,
	            approvalRequestId: approvalRequest.id,
	            message: approvalPlan.responseMessage,
	            operationLog,
	          });
	          return;
	        }

		        const directAdjustmentDetails = adjustmentContext
		          ? buildStockChangeSnapshot({
		              upsertItems: mutation.upsertItems,
		              deleteIds: mutation.deleteIds,
		              stock: state.stock,
		              products: state.products,
		              species: state.species,
		              batches: state.batches,
		              tankGroups: state.tankGroups,
		              orders: state.orders,
		            })
		          : null;
		        const operationLog = {
		          id: uid("log"),
		          time: new Date().toISOString(),
		          operator,
		          module: "库存明细",
		          action: adjustmentContext ? "盘库调整" : mutation.defaultAction,
		          detail: directAdjustmentDetails
		            ? `统一调整 ${directAdjustmentDetails.tanks.length} 个缸位，增加 ${directAdjustmentDetails.totals.addCount} 条，减少 ${directAdjustmentDetails.totals.removeCount} 条`
		            : mutation.defaultDetail,
		        };
		        const nextState = {
		          ...mutation.nextState,
		          notifications: soldFishConditionNotifications({ state: mutation.nextState, before: state.stock,
		            after: mutation.stockUpdates, account: req.auth.account, eventId: operationLog.id, changedAt: operationLog.time }).notifications,
		          stockStatusHistory: [...(Array.isArray(state.stockStatusHistory) ? state.stockStatusHistory : []),
		            ...stockStatusChanges({ before: state.stock, after: mutation.stockUpdates,
		              account: req.auth.account, source: "stock_mutation", changedAt: operationLog.time })],
		          inventoryAdjustmentDrafts: adjustmentContext?.draftId
		            ? clearInventoryAdjustmentDraft(state, operator, adjustmentContext.draftId, adjustmentContext.siteId)
		            : currentInventoryAdjustmentDrafts(state),
	          operationLogs: pushOperationLog(state.operationLogs, operationLog),
	        };
        await client.query(
          "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
          [stateId, JSON.stringify(await splitHistory(client, stateId, state, nextState))]
        );
        await client.query("COMMIT");
        const visibleNextState = siteVisibilityFilteredState(nextState, req.auth?.account);
        const visibleOrderIds = new Set((Array.isArray(visibleNextState.orders) ? visibleNextState.orders : [])
          .map((order) => String(order?.id ?? "")));
        const visibleShipmentIds = new Set((Array.isArray(visibleNextState.shipments) ? visibleNextState.shipments : [])
          .map((shipment) => String(shipment?.id ?? "")));
        const visibleOrderUpdates = mutation.orderUpdates
          .filter((order) => visibleOrderIds.has(String(order?.id ?? "")));
        const visibleShipmentUpdates = mutation.shipmentUpdates
          .filter((shipment) => visibleShipmentIds.has(String(shipment?.id ?? "")));
        sendJson(req, res, 200, {
          ok: true,
          stock: visibleNextState.stock,
          batches: visibleNextState.batches,
          orderUpdates: visibleOrderUpdates,
          shipmentUpdates: visibleShipmentUpdates,
          affectedOrderCount: visibleOrderUpdates.length,
          bioRecordUpdates: sanitizedMaintenanceDeltaForAuth(nextState, { bioRecordUpdates: mutation.bioRecordUpdates }, req.auth?.account).bioRecordUpdates,
          operationLog,
        });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
	      sendJson(req, res, Number(error?.statusCode ?? 400), {
	        ...(error?.code ? { code: error.code } : {}),
	        error: clientErrorText(error),
	      });
	    }
	    return;
	  }

		  if (url.pathname === "/api/maintenance/save" && req.method === "POST") {
		    try {
			      const body = await readBody(req, 4 * 1024 * 1024);
			      const rawChange = JSON.parse(body);
			      const rawMode = String(rawChange?.mode ?? "");
			      for (const permission of maintenanceRequiredPermissions(rawMode)) {
			        requireModulePermissionForAuth(req, permission.module, permission.action);
			      }
			      normalizeMaintenanceClientMutationId(rawChange?.clientMutationId);
			      // Transfer photos use the private draft route exclusively, never public uploads.
			      const externalizedChange = rawMode === "transferIssue" ? rawChange : await externalizeDataUrls(rawChange);
			      const preparedMutation = prepareMaintenanceMutation(externalizedChange);
		      const {
		        mode,
	        itemIds = [],
	        expectedItems = [],
	        items: transferItems = [],
	        targetSubTankId,
	        targetStatus,
	        moveNotes = "",
	        recordDate,
	        recordText = "",
	        treatmentBucket,
	        recordPhotos = [],
	        recordVideos = [],
	        lossDate,
	        lossReason = "",
	        lossProof = [],
		      } = preparedMutation.change;
	      const operator = authenticatedOperator(req);

	      const client = await pool.connect();
	      try {
	        const responseBody = await withMaintenanceTransaction(client, async () => {
          if (mode === "loss") return stockLossService.saveLoss({ client, req, preparedMutation });
          // Take the row lock before jsonb_to_record. If a concurrent issue
          // wins, a lateral projection started before the lock wait can still
          // contain the previous stock and mutation log, defeating replay.
          await client.query("SELECT id FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
          // These modes append history only. Leave old bio records in PostgreSQL.
          const fields = ["personnel", "sites", "tankGroups", "stock", "orders", "shipments",
            "products", "operationLogs", "notifications"];
          const { rows } = await client.query(
            `SELECT fields.* ${stateProjection(fields)}`, [stateId]
          );
          const state = rows[0] ?? {};
		        refreshLockedMaintenanceMutationAuth(req, state);
		        for (const permission of maintenanceRequiredPermissions(mode)) {
		          requireModulePermissionForAuth(req, permission.module, permission.action);
		        }
	        const stock = Array.isArray(state.stock) ? state.stock : [];
	        const bioRecords = []; // Only this transaction’s new rows, in append order.
	        const lossRecords = Array.isArray(state.lossRecords) ? state.lossRecords : [];
		        const operationLogs = Array.isArray(state.operationLogs) ? state.operationLogs : [];
		        const visibleSiteIds = visibleSiteIdsForAccount(req.auth?.account, state);
		        const canAccessSite = (siteId) => canAccessBioStockSite({
		          account: req.auth?.account,
		          visibleSiteIds,
		          stockSiteId: normalizeSiteId(siteId),
		        });
		        const stockSiteId = (item) => normalizeSiteId(
		          findSubTank(state, item?.subTankId)?.group?.siteId ?? item?.siteId
		        );
		        const requireVisibleStockItems = (items) => {
		          if ((Array.isArray(items) ? items : []).every((item) => canAccessSite(stockSiteId(item)))) return;
		          const error = new Error("不能操作未授权场地的库存鱼");
		          error.statusCode = 403;
		          throw error;
		        };
		        if (treatmentBucket) requireVisibleSiteForAuth(req, state, treatmentBucket.siteId);
		        const requestedIdSet = new Set(itemIds.map((id) => String(id)));
		        const requestedItems = stock.filter((item) => requestedIdSet.has(String(item?.id ?? "")));
		        if (requestedItems.length !== requestedIdSet.size) {
		          const error = new Error("部分库存鱼不存在或已被删除，请刷新后重试");
		          error.statusCode = mode === "record" && !treatmentBucket ? 400 : 409;
		          error.code = mode === "record" && !treatmentBucket ? "MAINTENANCE_ITEM_NOT_FOUND" : "MAINTENANCE_STALE";
		          throw error;
		        }
		        let receiveTarget = null;
		        if (mode === "transferReceive") {
		          receiveTarget = requireUniqueSubTank(state, targetSubTankId, "目标子缸");
		          requireMaintenanceSiteIds(
		            req,
		            state,
		            [normalizeSiteId(receiveTarget.group?.siteId)],
		            "不能签收到未授权场地的缸位"
		          );
		        }

		        // The row lock serializes concurrent double-clicks. The current
		        // account, module permission and site scope are all revalidated before
		        // an idempotent ledger replay, so revocation takes effect immediately.
		        const priorMutation = findMaintenanceMutationLog({
		          operationLogs,
		          operator,
		          clientMutationId: preparedMutation.clientMutationId,
		          digest: preparedMutation.digest,
		        });
		        if (priorMutation) {
		          const replaySiteIds = Array.isArray(priorMutation.operationLog?.maintenanceSiteIds)
		            ? priorMutation.operationLog.maintenanceSiteIds
		            : [];
		          if (replaySiteIds.length > 0) {
		            requireMaintenanceSiteIds(req, state, replaySiteIds);
		          } else if (mode !== "transferReceive") {
		            requireVisibleStockItems(requestedItems);
		          }
		          // Only a retry needs old records. Resolve current versions under the same lock.
          const replay = detachedHistory
            ? await client.query(
              `SELECT fields.*, (SELECT COALESCE(jsonb_agg(record ORDER BY position),'[]'::jsonb)
                FROM app_bio_records WHERE state_id=$1 AND btrim(COALESCE(record->>'id','')) = ANY($2::text[]))
                AS "bioRecords" ${stateProjection(["batches", "lossRecords"])}`,
              [stateId, priorMutation.deltaIds.bioRecordUpdateIds])
            : await client.query(
              `SELECT fields.* ${stateProjection(["bioRecords", "batches", "lossRecords"])}`, [stateId]
            );
          const replayState = { ...state, ...replay.rows[0] };
          const priorDelta = resolveMaintenanceDeltaByIds(replayState, priorMutation.deltaIds);
		          return {
		            ok: true,
		            idempotent: true,
		            ...sanitizedMaintenanceDeltaForAuth(replayState, priorDelta, req.auth?.account),
		            operationLog: priorMutation.operationLog,
		          };
		        }

		        if (mode !== "transferReceive") requireVisibleStockItems(requestedItems);

		        assertMaintenanceExpectedItems({
		          mode,
		          itemIds,
		          expectedItems,
		          currentItems: stock,
		        });
		        let nextStock = stock;
		        let nextBioRecords = bioRecords;
		        let nextLossRecords = lossRecords;
		        let nextBatches = state.batches;
		        let operationLog;
		        let stockUpdates = [];
		        let batchUpdates = [];
		        let bioRecordUpdates = [];
		        let lossRecordUpdates = [];

	        if (mode === "record") {
	          const requestedIds = Array.isArray(itemIds) ? itemIds.map((id) => String(id)) : [];
	          const idSet = new Set(requestedIds);
	          if (idSet.size === 0) throw new Error("请选择要维护记录的鱼");
		          const targetItems = stock.filter((item) => idSet.has(String(item.id)));
		          if (targetItems.length !== idSet.size) throw new Error("部分库存鱼不存在或已被删除");
		          requireVisibleStockItems(targetItems);
	          const shippedIds = shippedOutStockIds(state);
	          const bucketGroups = treatmentBucket ? assertBucketRecordMembers(treatmentBucket, itemIds, stock, {
	            stockSiteId, isInTank: item => isPhysicallyInTank(item, shippedIds),
	          }) : [];
	          const invalidItem = targetItems.find((item) => !isPhysicallyInTank(item, shippedIds));
	          if (invalidItem) throw new Error("已损耗、已发货或移缸在途的鱼不能添加维护记录");
	          const date = normalizeLocalDateTime(recordDate);
	          if (!date) throw new Error("请选择记录时间");
	          if (date > nowDatetimeInChina()) throw new Error("记录时间不能晚于当前时间");
	          const invalidDateItem = targetItems.find((item) => item.inDate && date < `${item.inDate}T00:00`);
	          if (invalidDateItem) throw new Error("记录时间不能早于入库日期");
	          const text = String(recordText ?? "").trim();
	          const photos = Array.isArray(recordPhotos) ? recordPhotos : [];
	          const videos = Array.isArray(recordVideos) ? recordVideos : [];
	          if (!text && photos.length === 0 && videos.length === 0) {
	            throw new Error("请填写记录内容或上传照片/视频");
	          }
	          // One atomic submission, with a separate history group per bucket.
	          const bucketRecords = new Map();
	          for (const group of bucketGroups) {
	            const fields = { bucketRecordId: uid("bucket-record"), bucketRecordScope: group.scope };
	            for (const id of group.itemIds) bucketRecords.set(id, fields);
	          }
	          const products = treatmentBucket ? new Map((state.products ?? []).map(product => [product.id, product.name])) : null;
	          const records = targetItems.map((item) => ({
	            id: uid("bio"),
		            siteId: stockSiteId(item),
	            stockItemId: item.id,
	            ...fishRecordLocation(item),
	            ...(treatmentBucket ? {
	              ...bucketRecords.get(item.id), bucketRecordKind: treatmentBucket.kind,
	              publicHidden: true, fishCode: item.code, productName: products.get(item.productId),
	            } : {}),
	            date,
	            text,
	            photos,
	            videos,
	            sourceType: "manual",
	            operator,
	          }));
		          nextBioRecords = [...bioRecords, ...records];
		          bioRecordUpdates = records;
	          operationLog = {
	            id: uid("log"),
	            time: new Date().toISOString(),
	            operator,
	            module: "日常管理",
	            action: "添加记录",
	            ...(treatmentBucket ? {
	              maintenanceSiteIds: [treatmentBucket.siteId],
	              detail: `治疗桶 ${bucketGroups.map(group => group.bucketNo).join("、")} 添加${treatmentBucket.kind}记录 ${targetItems.length} 条（${date}）`,
	            } : { detail: `批量添加观察/治疗记录 ${targetItems.length} 条（${date}）` }),
	          };
	        } else if (mode === "transferIssue") {
	          const movingItems = requestedItems;
	          const shippedIds = shippedOutStockIds(state);
	          const invalidItem = movingItems.find((item) => !isPhysicallyInTank(item, shippedIds));
	          if (invalidItem) throw httpError(409, "已损耗、已发货或移缸在途的鱼不能再次签发", "STOCK_TRANSFER_ISSUE_INVALID");
	          const sourceByStockId = new Map(movingItems.map((item) => {
	            const source = requireUniqueSubTank(state, item?.subTankId, "库存鱼当前缸位");
	            const fromSiteId = normalizeSiteId(source.group?.siteId);
	            if (normalizeSiteId(item?.siteId) !== fromSiteId) {
	              throw httpError(409, "库存鱼的场地与当前缸位不一致，请先修复库存位置", "STOCK_LOCATION_INVALID");
	            }
	            return [String(item.id), {
	              fromSiteId,
	              fromSubTankId: String(item.subTankId),
	              fromTankName: `${source.group.name} / ${source.subTank.name}`,
	            }];
	          }));
	          const sourceSiteIds = [...new Set([...sourceByStockId.values()].map((source) => source.fromSiteId))];
	          requireMaintenanceSiteIds(req, state, sourceSiteIds);
	          const notes = String(moveNotes ?? "").trim();
	          const issuedAt = new Date().toISOString();
	          const sites = getSitesFromState(state);
	          const { destination, crossSite } = transferIssueScope(sites, preparedMutation.change, sourceSiteIds);
	          const slipNo = crossSite ? newTransferSlipNo(todayInChina()) : "";
	          const transfers = new Map(movingItems.map((item) => {
	            const source = sourceByStockId.get(String(item.id));
	            return [String(item.id), {
	              id: uid("transfer"),
	              ...destination,
	              ...(source.fromSiteId !== destination.plannedSiteId ? { slipNo } : {}),
	              status: STOCK_TRANSFER_IN_TRANSIT,
	              issuedAt,
	              issuedBy: operator,
	              ...source,
	              notes,
	            }];
	          }));
	          if (crossSite) {
	            const outbound = movingItems.filter(item => transfers.get(String(item.id)).slipNo);
	            await insertTransferSlip(client, stateId, {
	              slipNo, issuedAt, operator, issuerName: authenticatedOperatorName(req), destination, notes,
	              items: issueSnapshot(outbound, transfers, sites, state.products),
	              photoIds: preparedMutation.change.transferPhotoIds, uploaderId: req.auth.account.id,
	            });
	          }
	          nextStock = stock.map((item) => {
	            const transfer = transfers.get(String(item?.id ?? ""));
	            return transfer ? { ...item, tankTransfer: transfer } : item;
	          });
	          const issueRecords = movingItems.map((item) => {
	            const transfer = transfers.get(String(item.id));
	            return {
	              id: uid("bio"),
	              siteId: transfer.fromSiteId,
	              stockItemId: item.id,
	              date: nowDatetimeInChina(),
	              text: `移缸签发：${transfer.fromTankName} → 移缸在途${notes ? `。备注：${notes}` : ""}`,
	              photos: [],
	              videos: [],
	              sourceType: "stockTransferIssued",
	              ...destination,
	              ...(transfer.slipNo ? { slipNo: transfer.slipNo } : {}),
	              transferId: transfer.id,
	              fromSiteId: transfer.fromSiteId,
	              fromSubTankId: transfer.fromSubTankId,
	              fromTankName: transfer.fromTankName,
	              issuedAt,
	              issuedBy: operator,
	              notes,
	              operator,
	            };
	          });
	          nextBioRecords = [...bioRecords, ...issueRecords];
	          stockUpdates = nextStock.filter((item) => transfers.has(String(item?.id ?? "")));
	          bioRecordUpdates = issueRecords;
	          operationLog = {
	            id: uid("log"),
	            time: issuedAt,
	            operator,
	            module: "日常管理",
	            action: "移缸签发",
	            ...(slipNo ? { transferSlipNo: slipNo } : {}),
	            detail: `签发移缸在途鱼 ${movingItems.length} 条 → ${destination.plannedSiteName}${slipNo ? ` · ${slipNo}` : ""}`,
	            maintenanceSiteIds: sourceSiteIds,
	          };
	        } else if (mode === "transferReceive") {
	          const targetId = String(targetSubTankId ?? "");
	          const targetTank = receiveTarget ?? requireUniqueSubTank(state, targetId, "目标子缸");
	          const targetSiteId = normalizeSiteId(targetTank.group?.siteId);
	          const targetName = `${targetTank.group.name} / ${targetTank.subTank.name}`;
	          requireMaintenanceSiteIds(req, state, [targetSiteId], "不能签收到未授权场地的缸位");
	          const receiveByStockId = new Map((Array.isArray(transferItems) ? transferItems : [])
	            .map((item) => [String(item?.stockItemId ?? ""), String(item?.transferId ?? "")]));
	          const activeTransferIdCounts = new Map();
	          for (const stockItem of stock.filter(isStockInTransfer)) {
	            const activeTransferId = stockTransferId(stockItem);
	            if (activeTransferId) activeTransferIdCounts.set(activeTransferId, (activeTransferIdCounts.get(activeTransferId) ?? 0) + 1);
	          }
	          const shippedIds = shippedOutStockIds(state);
	          for (const item of requestedItems) {
	            const expectedTransferId = receiveByStockId.get(String(item.id));
	            const transfer = item?.tankTransfer;
	            if (!isStockInTransfer(item) || !expectedTransferId || stockTransferId(item) !== expectedTransferId) {
	              throw httpError(409, "在途鱼已被签收、重新签发或状态已变化，请刷新后重试", "STOCK_TRANSFER_STALE");
	            }
	            const returning = transfer.fromSiteId === targetSiteId && transfer.fromSubTankId === targetId;
	            if (transfer.plannedSiteId && transfer.plannedSiteId !== targetSiteId && !returning) {
	              throw httpError(409, "请签收到指定目的场地。如未转出，可签回原缸。", "STOCK_TRANSFER_DESTINATION_MISMATCH");
	            }
	            if (activeTransferIdCounts.get(expectedTransferId) !== 1) {
	              throw httpError(409, "移缸签发 ID 不唯一，不能安全签收", "STOCK_TRANSFER_ID_NOT_UNIQUE");
	            }
	            if (!String(transfer?.issuedAt ?? "").trim() || !String(transfer?.fromSiteId ?? "").trim() ||
	                !String(transfer?.fromSubTankId ?? "").trim() || !String(transfer?.fromTankName ?? "").trim()) {
	              throw httpError(409, "移缸在途快照不完整，请联系管理员修复", "STOCK_TRANSFER_STATE_INVALID");
	            }
	            if (item?.lost || shippedIds.has(normalizeShipmentInventoryId(item.id))) {
	              throw httpError(409, "已损耗或已出库的鱼不能签收入缸", "STOCK_TRANSFER_RECEIVE_INVALID");
	            }
	          }
	          const receivedAt = new Date().toISOString();
	          const toSiteName = getSitesFromState(state).find(site => site.id === targetSiteId)?.name ?? targetSiteId;
	          const receivedTransfers = new Map(requestedItems.map((item) => [String(item.id), {
	            ...item.tankTransfer,
	            status: STOCK_TRANSFER_RECEIVED,
	            toSiteName,
	            receivedAt,
	            receivedBy: operator,
	            toSiteId: targetSiteId,
	            toSubTankId: targetId,
	            toTankName: targetName,
	          }]));
	          nextStock = stock.map((item) => {
	            const transfer = receivedTransfers.get(String(item?.id ?? ""));
	            return transfer
	              ? { ...item, siteId: targetSiteId, subTankId: targetId, tankTransfer: transfer }
	              : item;
	          });
	          const receiveRecords = requestedItems.map((item) => {
	            const transfer = receivedTransfers.get(String(item.id));
	            return {
	              id: uid("bio"),
	              siteId: targetSiteId,
	              stockItemId: item.id,
	              date: nowDatetimeInChina(),
	              text: `移缸签收：${transfer.fromTankName} → ${targetName}${transfer.notes ? `。签发备注：${transfer.notes}` : ""}`,
	              photos: [],
	              videos: [],
	              sourceType: "stockTransferReceived",
	              ...(transfer.slipNo ? { slipNo: transfer.slipNo } : {}),
	              ...(transfer.plannedSiteId ? { plannedSiteId: transfer.plannedSiteId, plannedSiteName: transfer.plannedSiteName } : {}),
	              transferId: transfer.id,
	              fromSiteId: transfer.fromSiteId,
	              fromSubTankId: transfer.fromSubTankId,
	              fromTankName: transfer.fromTankName,
	              toSiteId: targetSiteId,
	              toSubTankId: targetId,
	              toTankName: targetName,
	              issuedAt: transfer.issuedAt,
	              issuedBy: transfer.issuedBy,
	              receivedAt,
	              receivedBy: operator,
	              notes: String(transfer.notes ?? ""),
	              operator,
	            };
	          });
	          nextBioRecords = [...bioRecords, ...receiveRecords];
	          stockUpdates = nextStock.filter((item) => receivedTransfers.has(String(item?.id ?? "")));
	          bioRecordUpdates = receiveRecords;
	          await recordTransferOutcomes(client, stateId, stockUpdates);
	          operationLog = {
	            id: uid("log"),
	            time: receivedAt,
	            operator,
	            module: "日常管理",
	            action: "移缸签收",
	            detail: `签收入缸 ${requestedItems.length} 条至「${targetName}」`,
	            maintenanceSiteIds: [targetSiteId],
	          };
	        } else if (mode === "status") {
	          const requestedIds = Array.isArray(itemIds) ? itemIds.map((id) => String(id)) : [];
	          const idSet = new Set(requestedIds);
	          if (idSet.size === 0) throw new Error("请选择要设置状态的鱼");
		          const targetItems = stock.filter((item) => idSet.has(String(item.id)));
		          if (targetItems.length !== idSet.size) throw new Error("部分库存鱼不存在或已被删除");
		          requireVisibleStockItems(targetItems);
	          const shippedIds = shippedOutStockIds(state);
	          const invalidItem = targetItems.find((item) => !isPhysicallyInTank(item, shippedIds));
	          if (invalidItem) throw new Error("已损耗、已发货或移缸在途的鱼不能设置状态");
          const nextStatus = String(targetStatus ?? "").trim();
          const statusLabels = { healthy: "正常", feeding: "开口", sick: "疾病" };
          const condition = Object.fromEntries(["healthStatus", "feeding", "feedingType", "diseaseNote"]
            .filter(key => Object.hasOwn(preparedMutation.change, key)).map(key => [key, preparedMutation.change[key]]));
          const independent = Object.keys(condition).length > 0;
          if (!independent && !Object.prototype.hasOwnProperty.call(statusLabels, nextStatus)) throw new Error("请选择目标状态");
          const changes = new Map(targetItems.map(item => {
            if (condition.feedingType && (condition.feeding ?? stockFeeding(item)) !== true) throw new Error("只有已开口的鱼可以填写开口类型");
            if (condition.diseaseNote && (condition.healthStatus ?? (item.status === "sick" ? "sick" : "healthy")) !== "sick") throw new Error("只有疾病状态的鱼可以填写疾病备注");
            return [String(item.id), independent ? applyStockCondition(item, condition)
              : preserveLegacyStockCondition({ ...item, status: nextStatus }, item)];
          }));
          const changedItems = targetItems.filter(item => {
            const next = changes.get(String(item.id));
            return next.status !== item.status || stockFeeding(next) !== stockFeeding(item) || stockFeedingType(next) !== stockFeedingType(item) || stockDiseaseNote(next) !== stockDiseaseNote(item);
          });
          if (changedItems.length === 0) throw new Error("所选鱼的状态或标注未发生变化");
          const conditionSummary = item => `${item.status === "sick" ? `疾病${stockDiseaseNote(item) ? `（${stockDiseaseNote(item)}）` : ""}` : "健康"} · ${stockFeeding(item) === null ? "开口未记录" : stockFeeding(item) ? `开口${stockFeedingType(item) ? `（${stockFeedingType(item)}）` : ""}` : "不开口"}`;
          const date = todayInChina();
          const statusRecords = changedItems.map(item => ({
            id: uid("bio"), siteId: stockSiteId(item), stockItemId: item.id, date,
            ...fishRecordLocation(item),
            text: `状态调整：${conditionSummary(item)} → ${conditionSummary(changes.get(String(item.id)))}`,
            photos: [], videos: [], sourceType: "manual", operator,
          }));
          const changedIdSet = new Set(changedItems.map(item => String(item.id)));
          nextStock = stock.map(item => changedIdSet.has(String(item.id)) ? changes.get(String(item.id)) : item);
          nextBioRecords = [...bioRecords, ...statusRecords];
          stockUpdates = nextStock.filter(item => changedIdSet.has(String(item.id)));
          bioRecordUpdates = statusRecords;
          operationLog = {
            id: uid("log"), time: new Date().toISOString(), operator,
            module: "日常管理", action: "修改记录",
            detail: `批量设置状态或标注 ${changedItems.length} 条`,
          };
	        } else {
	          throw new Error("Unsupported maintenance save mode");
	        }

		        const treatmentLifecycle = reconcileOffTankTreatmentLifecycle(state,
                  { ...state, stock: nextStock, bioRecords: nextBioRecords },
                  { operator, createId: uid, date: nowDatetimeInChina(), shippedIds: shippedOutStockIds(state) });
                if (treatmentLifecycle.bioRecords.length) {
                  nextStock = treatmentLifecycle.state.stock;
                  nextBioRecords = treatmentLifecycle.state.bioRecords;
                  const updatedById = new Map(treatmentLifecycle.stockUpdates.map(item => [item.id, item]));
                  stockUpdates = stockUpdates.map(item => updatedById.get(item.id) || item);
                  bioRecordUpdates = [...bioRecordUpdates, ...treatmentLifecycle.bioRecords];
                }
                operationLog = withMaintenanceMutationMetadata(operationLog, {
		          clientMutationId: preparedMutation.clientMutationId,
		          digest: preparedMutation.digest,
		          delta: {
		            stockUpdates,
		            batchUpdates,
		            bioRecordUpdates,
		            lossRecordUpdates,
		          },
		        });
		        const nextOperationLogs = pushOperationLog(operationLogs, operationLog);
		        const statusChanges = stockStatusChanges({ before: stock, after: stockUpdates,
            account: req.auth.account, source: "batch_status", changedAt: operationLog.time });
          const conditionNotices = soldFishConditionNotifications({ state, before: stock, after: stockUpdates,
            account: req.auth.account, eventId: operationLog.id, changedAt: operationLog.time });
          // Assemble a small patch first. Merge once, without sending the old
          // history over the wire or rewriting the whole document for each key.
          const patch = {
            operationLogs: nextOperationLogs,
            ...(stockUpdates.length && { stock: nextStock }),
            ...(conditionNotices.added.length && { notifications: conditionNotices.notifications }),
          };
          const planned = detachedHistory
            ? planLockedPatch(state, patch, new Set(["stock", "operationLogs", "notifications"]))
            : { sql: "$2::jsonb", params: [JSON.stringify(patch)] };
          const updateValues = [stateId, ...planned.params];
          if (detachedHistory) await appendHistory(client, stateId, nextBioRecords);
          else updateValues.push(JSON.stringify(nextBioRecords));
          const changes = appendStockStatusHistorySql(planned.sql, statusChanges, value => {
            updateValues.push(value); return `$${updateValues.length}`;
          });
          await client.query(detachedHistory
            ? `UPDATE app_state SET data = data || ${changes}, updated_at=now() WHERE id=$1`
            : `UPDATE app_state SET data = data || jsonb_set(${changes}, '{bioRecords}',
              COALESCE(data -> 'bioRecords', '[]'::jsonb) || $3::jsonb, true),
              updated_at = now() WHERE id = $1`, updateValues
          );
          const committedState = {
		          ...state,
		          stock: nextStock,
		          batches: nextBatches,
		          bioRecords: nextBioRecords,
		          lossRecords: nextLossRecords,
		          operationLogs: nextOperationLogs,
		        };
		        const sanitizedDelta = sanitizedMaintenanceDeltaForAuth(committedState, {
		          stockUpdates,
		          batchUpdates,
		          bioRecordUpdates,
		          lossRecordUpdates,
		        }, req.auth?.account);
		        return {
		          ok: true,
		          idempotent: false,
		          ...sanitizedDelta,
		          operationLog,
		        };
	        });
	        sendJson(req, res, 200, responseBody);
	      } finally {
	        client.release();
	      }
		    } catch (error) {
		      sendJson(req, res, Number(error?.statusCode ?? 400), {
		        ok: false,
		        code: String(error?.code ?? "MAINTENANCE_SAVE_FAILED"),
		        error: clientErrorText(error) || "维护记录保存失败",
		      });
	    }
	    return;
	  }

		  if (url.pathname === "/api/tank-groups/save" && req.method === "POST") {
		    try {
		      const body = await readBody(req);
		      const rawChange = JSON.parse(body);
		      const rawMode = String(rawChange?.mode ?? "");
	      const operator = authenticatedOperator(req);
	      if (!rawMode) {
	        sendJson(req, res, 400, { error: "Missing tank group save mode" });
	        return;
	      }

	      const client = await pool.connect();
	      try {
	        await client.query("BEGIN");
	        const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
	        const state = rows[0]?.data ?? {};
	        const tankGroups = Array.isArray(state.tankGroups) ? state.tankGroups : [];
	        const operationLogs = Array.isArray(state.operationLogs) ? state.operationLogs : [];
		        refreshLockedMutationAuth(req, state, { code: "TANK_GROUP_ACCOUNT_CHANGED" });
		        validateTankGroupTopology(tankGroups);
	        if (rawMode === "deleteGroup" || rawMode === "deleteSubTank") {
	          requireModulePermissionForAuth(req, "tankGroups", "delete");
		          const targetGroupId = String(rawChange.groupId ?? "");
		          const targetGroup = tankGroups.find((item) => String(item?.id ?? "") === targetGroupId);
		          if (!targetGroup) throw new Error("缸组不存在或已被删除");
		          requireVisibleSiteForAuth(req, state, normalizeSiteId(targetGroup.siteId), "不能操作未授权场地的缸组");
	        } else if (rawMode === "upsertGroup") {
	          const rawGroup = rawChange.group && typeof rawChange.group === "object" ? rawChange.group : {};
		          const existingGroup = rawGroup.id
		            ? tankGroups.find((item) => String(item?.id ?? "") === String(rawGroup.id))
		            : null;
		          const groupExists = Boolean(existingGroup);
	          requireModulePermissionForAuth(req, "tankGroups", groupExists ? "update" : "create");
		          const requestedSiteId = normalizeSiteId(rawGroup.siteId ?? existingGroup?.siteId);
		          if (existingGroup && requestedSiteId !== normalizeSiteId(existingGroup.siteId)) {
		            throw httpError(409, "已有缸组不能通过普通保存迁移场地", "TANK_GROUP_SITE_CHANGE_FORBIDDEN");
		          }
		          requireVisibleSiteForAuth(req, state, requestedSiteId, "不能在未授权场地保存缸组");
	        } else if (rawMode === "upsertSubTank") {
	          const targetGroupId = String(rawChange.groupId ?? "");
	          const targetGroup = tankGroups.find((item) => String(item?.id ?? "") === targetGroupId);
	          if (!targetGroup) throw new Error("缸组不存在或已被删除");
		          requireVisibleSiteForAuth(req, state, normalizeSiteId(targetGroup.siteId), "不能操作未授权场地的缸组");
	          const rawSubTank = rawChange.subTank && typeof rawChange.subTank === "object" ? rawChange.subTank : {};
	          const subTankExists = rawSubTank.id && (Array.isArray(targetGroup.subTanks) ? targetGroup.subTanks : [])
	            .some((item) => String(item?.id ?? "") === String(rawSubTank.id));
	          requireModulePermissionForAuth(req, "tankGroups", subTankExists ? "update" : "create");
	        } else {
	          throw new Error("Unsupported tank group save mode");
	        }
	        const {
	          mode,
	          group,
	          groupId,
	          subTank,
	          subTankId,
	        } = await externalizeDataUrls(rawChange);
	        let nextTankGroups = tankGroups;
	        let operationLog;

	        if (mode === "upsertGroup") {
	          const rawGroup = group && typeof group === "object" ? group : {};
	          const existing = rawGroup.id ? tankGroups.find((item) => item.id === rawGroup.id) : null;
	          if (!existing && isLegacyRoomId(tankGroups, rawGroup.id)) {
	            throw httpError(409, "该房间的缸位结构已调整，请刷新页面后操作，不能重新创建原房间", "TANK_GROUP_RESTRUCTURED");
	          }
	          const existingSubTanks = existing?.subTanks ?? (Array.isArray(rawGroup.subTanks) ? rawGroup.subTanks.map(normalizeSubTank) : []);
	          const normalizedGroup = normalizeTankGroup(rawGroup, existingSubTanks, existing);
	          const duplicate = tankGroups.find((item) =>
	            item.id !== normalizedGroup.id &&
	            normalizeSiteId(item.siteId) === normalizedGroup.siteId &&
	            String(item.name ?? "").trim() === normalizedGroup.name
	          );
	          if (duplicate) throw new Error("缸组名已存在，请使用不同的名称");

	          const exists = tankGroups.some((item) => item.id === normalizedGroup.id);
	          nextTankGroups = exists
	            ? tankGroups.map((item) => item.id === normalizedGroup.id ? normalizedGroup : item)
	            : [...tankGroups, normalizedGroup];
	          const changeParts = [];
	          if (existing && String(existing.name ?? "") !== normalizedGroup.name) {
	            changeParts.push(`名称「${existing.name || "未填写"}」→「${normalizedGroup.name}」`);
	          }
	          if (existing && String(existing.location ?? "") !== normalizedGroup.location) {
	            changeParts.push(`位置「${existing.location || "未填写"}」→「${normalizedGroup.location || "未填写"}」`);
	          }
	          operationLog = {
	            id: uid("log"),
	            time: new Date().toISOString(),
	            operator,
	            module: "缸组管理",
	            action: exists ? "修改记录" : "添加记录",
	            detail: exists
	              ? `修改缸组「${normalizedGroup.name}」（${normalizedGroup.id}）${changeParts.length ? `：${changeParts.join("，")}` : ""}`
	              : `新增缸组「${normalizedGroup.name}」（${normalizedGroup.id}）`,
	          };
	        } else if (mode === "deleteGroup") {
	          const targetId = String(groupId ?? "");
	          const target = tankGroups.find((item) => item.id === targetId);
	          if (!target) throw new Error("缸组不存在或已被删除");
	          if (target.legacyRoomId && !tankGroups.some(item => item.id !== target.id && item.legacyRoomId === target.legacyRoomId && normalizeSiteId(item.siteId) === normalizeSiteId(target.siteId))) {
	            throw httpError(409, "这是原房间历史的最后一个查看入口，请先保留其他关联缸组再删除", "LEGACY_ROOM_LAST_REFERENCE");
	          }
	          const subTankIds = Array.isArray(target.subTanks) ? target.subTanks.map((item) => item.id) : [];
	          const activeCount = activeStockCountForSubTanks(state, subTankIds);
	          if (activeCount > 0) throw new Error(`该缸组还有 ${activeCount} 条在缸库存，不能删除`);
	          const inTransitReferences = inTransitSourceReferenceCount(state, subTankIds);
	          if (inTransitReferences > 0) {
	            throw httpError(409, `该缸组仍是 ${inTransitReferences} 条移缸在途鱼的签发来源，完成签收后再删除`, "TANK_IN_TRANSIT_SOURCE_REFERENCED");
	          }
	          nextTankGroups = tankGroups.filter((item) => item.id !== targetId);
	          operationLog = {
	            id: uid("log"),
	            time: new Date().toISOString(),
	            operator,
	            module: "缸组管理",
	            action: "删除记录",
	            detail: `删除缸组「${target.name}」（${target.id}），包含 ${subTankIds.length} 个子缸`,
	          };
	        } else if (mode === "upsertSubTank") {
	          const targetGroupId = String(groupId ?? "");
	          const groupIndex = tankGroups.findIndex((item) => item.id === targetGroupId);
	          if (groupIndex < 0) throw new Error("缸组不存在或已被删除");
	          const targetGroup = tankGroups[groupIndex];
	          const rawSubTank = subTank && typeof subTank === "object" ? subTank : {};
	          const normalizedSubTank = normalizeSubTank(rawSubTank);
	          const currentSubTanks = Array.isArray(targetGroup.subTanks) ? targetGroup.subTanks : [];
	          const duplicate = currentSubTanks.find((item) =>
	            item.id !== normalizedSubTank.id && String(item.name ?? "").trim() === normalizedSubTank.name
	          );
	          if (duplicate) throw new Error("该缸组内已存在同名子缸，请使用不同的名称");
	          const existing = currentSubTanks.find((item) => item.id === normalizedSubTank.id);
	          const nextSubTanks = existing
	            ? currentSubTanks.map((item) => item.id === normalizedSubTank.id ? normalizedSubTank : item)
	            : [...currentSubTanks, normalizedSubTank];
	          nextTankGroups = tankGroups.map((item, index) =>
	            index === groupIndex ? { ...targetGroup, subTanks: nextSubTanks } : item
	          );
	          operationLog = {
	            id: uid("log"),
	            time: new Date().toISOString(),
	            operator,
	            module: "缸组管理",
	            action: existing ? "修改记录" : "添加记录",
	            detail: existing
	              ? `修改缸组「${targetGroup.name}」（${targetGroup.id}）子缸「${existing.name}」（${normalizedSubTank.id}）→「${normalizedSubTank.name}」`
	              : `在缸组「${targetGroup.name}」（${targetGroup.id}）新增子缸「${normalizedSubTank.name}」（${normalizedSubTank.id}）`,
	          };
	        } else if (mode === "deleteSubTank") {
	          const targetGroupId = String(groupId ?? "");
	          const targetSubTankId = String(subTankId ?? "");
	          const groupIndex = tankGroups.findIndex((item) => item.id === targetGroupId);
	          if (groupIndex < 0) throw new Error("缸组不存在或已被删除");
	          const targetGroup = tankGroups[groupIndex];
	          const currentSubTanks = Array.isArray(targetGroup.subTanks) ? targetGroup.subTanks : [];
	          const targetSubTank = currentSubTanks.find((item) => item.id === targetSubTankId);
	          if (!targetSubTank) throw new Error("子缸不存在或已被删除");
	          const activeCount = activeStockCountForSubTank(state, targetSubTankId);
	          if (activeCount > 0) throw new Error(`该子缸还有 ${activeCount} 条在缸库存，不能删除`);
	          const inTransitReferences = inTransitSourceReferenceCount(state, targetSubTankId);
	          if (inTransitReferences > 0) {
	            throw httpError(409, `该子缸仍是 ${inTransitReferences} 条移缸在途鱼的签发来源，完成签收后再删除`, "TANK_IN_TRANSIT_SOURCE_REFERENCED");
	          }
	          const nextSubTanks = currentSubTanks.filter((item) => item.id !== targetSubTankId);
	          nextTankGroups = tankGroups.map((item, index) =>
	            index === groupIndex ? { ...targetGroup, subTanks: nextSubTanks } : item
	          );
	          operationLog = {
	            id: uid("log"),
	            time: new Date().toISOString(),
	            operator,
	            module: "缸组管理",
	            action: "删除记录",
	            detail: `删除缸组「${targetGroup.name}」（${targetGroup.id}）子缸「${targetSubTank.name}」（${targetSubTank.id}）`,
	          };
	        } else {
	          throw new Error("Unsupported tank group save mode");
	        }
		        validateTankGroupTopology(nextTankGroups);

	        const nextState = {
	          ...state,
	          tankGroups: nextTankGroups,
	          operationLogs: pushOperationLog(operationLogs, operationLog),
	        };
	        await client.query(
	          "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
	          [stateId, JSON.stringify(nextState)]
	        );
	        await client.query("COMMIT");
	        sendJson(req, res, 200, {
	          ok: true,
	          tankGroups: nextTankGroups,
	          operationLog,
	        });
	      } catch (error) {
	        await client.query("ROLLBACK");
	        throw error;
	      } finally {
	        client.release();
	      }
		    } catch (error) {
		      sendJson(req, res, Number(error?.statusCode ?? 400), {
		        error: clientErrorText(error) || "缸组保存失败",
		        ...(error?.code ? { code: error.code } : {}),
		      });
	    }
	    return;
	  }

      if (url.pathname === "/api/daily-logs/save" && req.method === "POST") {
        let client;
        try {
          const rawChange = await externalizeDataUrls(JSON.parse(await readBody(req) || "{}"));
          const preparedChange = rawChange?.log && typeof rawChange.log === "object"
            ? { ...rawChange, log: { ...rawChange.log, id: String(rawChange.log.id ?? "").trim() || uid("daily") } }
            : rawChange;
          const targetId = String(preparedChange?.deleteId ?? preparedChange?.log?.id ?? "").trim();
          if (!targetId) throw new Error("缺少养护日志编号");

          client = await pool.connect();
          await client.query("BEGIN");
          const { rows } = detachedHistory ? await readDailyTarget(client, stateId, targetId) : await client.query(
            `SELECT
               data -> 'sites' AS sites,
               data -> 'tankGroups' AS tank_groups,
               data -> 'personnel' AS personnel,
               COALESCE((
                 SELECT jsonb_agg(log_row.log_item ORDER BY log_row.ordinality)
                 FROM jsonb_array_elements(COALESCE(app_state.data -> 'logs', '[]'::jsonb))
                   WITH ORDINALITY AS log_row(log_item, ordinality)
                 WHERE btrim(COALESCE(log_row.log_item ->> 'id', '')) = $2
               ), '[]'::jsonb) AS matching_logs
             FROM app_state
             WHERE id = $1
             FOR UPDATE`,
            [stateId, targetId]
          );
          const projectedState = {
            sites: Array.isArray(rows[0]?.sites) ? rows[0].sites : [],
            tankGroups: Array.isArray(rows[0]?.tank_groups) ? rows[0].tank_groups : [],
            personnel: Array.isArray(rows[0]?.personnel) ? rows[0].personnel : [],
          };
          refreshLockedMaintenanceMutationAuth(req, projectedState);
          const plan = planDailyLogSave({
            change: preparedChange,
            matchingLogs: Array.isArray(rows[0]?.matching_logs) ? rows[0].matching_logs : [],
            tankGroups: projectedState.tankGroups,
            operator: authenticatedOperator(req),
            now: nowDatetimeInChina(),
          });
          requireModulePermissionForAuth(req, "daily", plan.mode === "delete" ? "delete" : plan.mode === "update" ? "update" : "create");
          if (plan.current) {
            requireVisibleSiteForAuth(req, projectedState, plan.currentSiteId, "不能修改未授权场地的养护日志");
          }
          requireVisibleSiteForAuth(req, projectedState, plan.siteId, "不能修改未授权场地的养护日志");
          if (plan.current?.inheritedTankGroupIds?.length || isLegacyRoomId(projectedState.tankGroups, plan.current?.tankGroupId) || isLegacyRoomId(projectedState.tankGroups, plan.log?.tankGroupId)) {
            throw httpError(409, "继承的历史养护记录仅供查阅，不能新增、修改或删除", "LEGACY_ROOM_HISTORY_READ_ONLY");
          }
          if (plan.mode === "update" && plan.currentSiteId !== plan.siteId) {
            const error = new Error("不能通过修改养护日志变更所属场地");
            error.statusCode = 409;
            error.code = "DAILY_LOG_SITE_CHANGE_FORBIDDEN";
            throw error;
          }

          if (plan.idempotent) {
            await client.query("COMMIT");
            sendJson(req, res, 200, { ok: true, idempotent: true, changedLog: plan.current });
            return;
          }

          const currentGroupId = plan.current ? dailyLogGroupId(projectedState, plan.current) : "";
          const scopeNormalized = dailyLogScopeNormalized(plan.current, plan.log, currentGroupId);
          const groupChanged = Boolean(plan.current && (currentGroupId !== String(plan.log?.tankGroupId ?? "") || !scopeNormalized && String(plan.current.subTankId ?? "") !== String(plan.log?.subTankId ?? "")));
          const preserveSyncedStockIds = Boolean(
            plan.mode === "update" && !groupChanged && (Array.isArray(plan.current?.syncedStockItemIds) || scopeNormalized)
          );
          const preserveLegacyTargets = preserveSyncedStockIds && !Array.isArray(plan.current?.syncedStockItemIds);
          const preservedStockIds = preserveSyncedStockIds && !preserveLegacyTargets
            ? plan.current.syncedStockItemIds.map((id) => String(id ?? "").trim()).filter(Boolean)
            : [];
          const targetGroup = plan.log
            ? projectedState.tankGroups.find((group) => String(group?.id ?? "").trim() === String(plan.log.tankGroupId ?? "").trim())
            : null;
          const targetSubTankIds = Array.isArray(targetGroup?.subTanks)
            ? targetGroup.subTanks.map((tank) => String(tank?.id ?? "").trim()).filter(id => id && (!plan.log?.subTankId || id === plan.log.subTankId))
            : [];
          if (plan.log) {
            const targetSubTankIdSet = new Set(targetSubTankIds);
            const ambiguousTargetSubTank = targetSubTankIds.some((subTankId) => {
              let matches = 0;
              for (const group of projectedState.tankGroups) {
                matches += (Array.isArray(group?.subTanks) ? group.subTanks : [])
                  .filter((tank) => String(tank?.id ?? "").trim() === subTankId)
                  .length;
              }
              return matches !== 1;
            });
            if (targetSubTankIdSet.size !== targetSubTankIds.length || ambiguousTargetSubTank) {
              const error = new Error("缸位 ID 不唯一，无法安全同步养护日志");
              error.statusCode = 409;
              error.code = "DAILY_LOG_SYNC_ID_CONFLICT";
              throw error;
            }
          }
          const { rows: syncRows } = await client.query(
            `WITH outbound_stock_ids AS MATERIALIZED (
               SELECT DISTINCT btrim(stock_id.value) AS stock_id
               FROM app_state source,
                    jsonb_array_elements(COALESCE(source.data -> 'shipments', '[]'::jsonb)) AS shipment(item),
                    jsonb_array_elements_text(COALESCE(shipment.item -> 'itemStockIds', '[]'::jsonb)) AS stock_id(value)
               WHERE source.id = $1
                 AND COALESCE(shipment.item ->> 'status', '') <> 'preparing'
                 AND btrim(stock_id.value) <> ''
               UNION
               SELECT DISTINCT btrim(order_item.item ->> 'stockItemId') AS stock_id
               FROM app_state source,
                    jsonb_array_elements(COALESCE(source.data -> 'orders', '[]'::jsonb)) AS order_row(item),
                    jsonb_array_elements(COALESCE(order_row.item -> 'items', '[]'::jsonb)) AS order_item(item)
               WHERE source.id = $1
                 AND COALESCE(order_row.item ->> 'status', '') = 'completed'
                 AND btrim(COALESCE(order_item.item ->> 'inventoryRemovedAt', '')) = ''
                 AND btrim(COALESCE(order_item.item ->> 'stockItemId', '')) <> ''
             ), prior_bio_records AS MATERIALIZED (
               SELECT bio_row.item, bio_row.ordinality
               ${detachedHistory ? `FROM (SELECT record AS item,position AS ordinality FROM app_bio_records WHERE state_id=$1) AS bio_row
               WHERE TRUE` : `FROM app_state source,
                    jsonb_array_elements(COALESCE(source.data -> 'bioRecords', '[]'::jsonb))
                      WITH ORDINALITY AS bio_row(item, ordinality)
               WHERE source.id = $1`}
                 AND bio_row.item ->> 'sourceType' = 'dailyLog'
                 AND btrim(COALESCE(bio_row.item ->> 'sourceLogId', '')) = $2
             ), prior_synced_stock_ids AS MATERIALIZED (
               SELECT DISTINCT btrim(COALESCE(item ->> 'stockItemId', '')) AS stock_id
               FROM prior_bio_records
               WHERE $6::boolean AND btrim(COALESCE(item ->> 'stockItemId', '')) <> ''
             )
             SELECT
               COALESCE((
                 SELECT jsonb_agg(stock_row.item ORDER BY stock_row.ordinality)
                 FROM app_state source,
                      jsonb_array_elements(COALESCE(source.data -> 'stock', '[]'::jsonb))
                        WITH ORDINALITY AS stock_row(item, ordinality)
                 WHERE source.id = $1
                   AND (
                     ($3::boolean AND (btrim(COALESCE(stock_row.item ->> 'id', '')) = ANY($4::text[])
                       OR ($6::boolean AND btrim(COALESCE(stock_row.item ->> 'id', '')) IN (
                         SELECT stock_id FROM prior_synced_stock_ids
                       ))))
                     OR
                     (NOT $3::boolean
                       AND btrim(COALESCE(stock_row.item ->> 'subTankId', '')) = ANY($5::text[])
                       AND lower(COALESCE(stock_row.item ->> 'lost', 'false')) <> 'true'
                       AND COALESCE(stock_row.item -> 'tankTransfer' ->> 'status', '') <> 'in_transit'
                       AND btrim(COALESCE(stock_row.item -> 'offTankTreatment' ->> 'id', '')) = ''
                       AND NOT EXISTS (
                         SELECT 1 FROM outbound_stock_ids outbound
                         WHERE outbound.stock_id = btrim(COALESCE(stock_row.item ->> 'id', ''))
                       )
                     )
                   )
               ), '[]'::jsonb) AS target_stock,
               COALESCE((
                 SELECT jsonb_agg(bio_row.item ORDER BY bio_row.ordinality)
                 FROM prior_bio_records AS bio_row
               ), '[]'::jsonb) AS existing_bio_records`,
            [stateId, targetId, preserveSyncedStockIds, preservedStockIds, targetSubTankIds, preserveLegacyTargets]
          );
          const targetStock = Array.isArray(syncRows[0]?.target_stock) ? syncRows[0].target_stock : [];
          const existingBioRecords = Array.isArray(syncRows[0]?.existing_bio_records) ? syncRows[0].existing_bio_records : [];
          const existingBioByStockId = new Map(existingBioRecords.map((record) => [String(record?.stockItemId ?? ""), record]));
          const bioRecordUpdates = plan.log
            ? targetStock.map((item) => syncedDailyLogRecord(
                { ...projectedState, stock: targetStock },
                plan.log,
                item,
                existingBioByStockId.get(String(item?.id ?? "")) ?? null,
                groupChanged
              ))
            : [];
          if (plan.log && preserveSyncedStockIds) {
            // A later loss, transfer or removal must not erase the original
            // treatment history when only its wording/scope metadata is edited.
            const updatedStockIds = new Set(bioRecordUpdates.map(record => String(record.stockItemId)));
            for (const previous of existingBioRecords) {
              if (!updatedStockIds.has(String(previous.stockItemId))) {
                bioRecordUpdates.push(syncedDailyLogRecord(projectedState, plan.log,
                  { id: previous.stockItemId, subTankId: previous.subTankId }, previous, false));
              }
            }
          }
          const deletedBioRecordIds = existingBioRecords
            .map((record) => String(record?.id ?? "").trim())
            .filter(Boolean);
          const storedLog = plan.log
            ? {
                ...plan.log,
                syncedStockItemIds: [...new Set([
                  ...(preserveSyncedStockIds ? preservedStockIds : []),
                  ...bioRecordUpdates.map(record => String(record.stockItemId ?? "").trim()),
                ].filter(Boolean))],
                syncedAt: new Date().toISOString(),
              }
            : null;
          const checkedStockIds = targetStock.map((item) => String(item?.id ?? "").trim()).filter(Boolean);
          const checkedBioIds = [...new Set([
            ...existingBioRecords.map((record) => String(record?.id ?? "").trim()),
            ...bioRecordUpdates.map((record) => String(record?.id ?? "").trim()),
          ].filter(Boolean))];
          const { rows: identityRows } = await client.query(
            `SELECT
               COALESCE((
                 SELECT jsonb_object_agg(stock_id, stock_count)
                 FROM (
                   SELECT btrim(COALESCE(stock_row.item ->> 'id', '')) AS stock_id, count(*)::int AS stock_count
                   FROM app_state source,
                        jsonb_array_elements(COALESCE(source.data -> 'stock', '[]'::jsonb)) AS stock_row(item)
                   WHERE source.id = $1
                     AND btrim(COALESCE(stock_row.item ->> 'id', '')) = ANY($2::text[])
                   GROUP BY btrim(COALESCE(stock_row.item ->> 'id', ''))
                 ) counts
               ), '{}'::jsonb) AS stock_id_counts,
               COALESCE((
                 SELECT jsonb_agg(bio_row.item)
                 ${detachedHistory ? `FROM (SELECT record AS item FROM app_bio_records WHERE state_id=$1) AS bio_row
                 WHERE TRUE` : `FROM app_state source,
                      jsonb_array_elements(COALESCE(source.data -> 'bioRecords', '[]'::jsonb)) AS bio_row(item)
                 WHERE source.id = $1`}
                   AND btrim(COALESCE(bio_row.item ->> 'id', '')) = ANY($3::text[])
               ), '[]'::jsonb) AS global_bio_records`,
            [stateId, checkedStockIds, checkedBioIds]
          );
          assertDailyLogSyncIdentity({
            targetStock,
            existingBioRecords,
            bioRecordUpdates,
            globalStockIdCounts: identityRows[0]?.stock_id_counts ?? {},
            globalBioRecords: identityRows[0]?.global_bio_records ?? [],
          });

          const operationLog = {
            id: uid("log"),
            time: new Date().toISOString(),
            operator: authenticatedOperator(req),
            module: "日常管理",
            action: plan.mode === "delete" ? "删除记录" : plan.mode === "update" ? "修改记录" : "添加记录",
            detail: `${plan.operationDetail}${plan.log ? `，同步 ${bioRecordUpdates.length} 条鱼` : ""}`,
          };
          // Only the legacy inline store needs separate large JSONB rewrites.
          // Nested jsonb_set + jsonb_agg retained several expanded copies of all
          // fish history at once and exceeded 2 GB with 100k+ history records.
          if (detachedHistory) {
            await saveDailyCore(client, stateId, targetId, storedLog, plan.mode, operationLog, MAX_OPERATION_LOGS);
          } else await client.query(
            `UPDATE app_state
             SET data = jsonb_set(
               data,
               '{logs}',
               CASE $4::text
               WHEN 'create' THEN COALESCE(data -> 'logs', '[]'::jsonb) || jsonb_build_array($3::jsonb)
               WHEN 'update' THEN (
                 SELECT COALESCE(json_agg(
                   CASE WHEN btrim(COALESCE(log_row.log_item ->> 'id', '')) = $2 THEN $3::jsonb ELSE log_row.log_item END
                   ORDER BY log_row.ordinality
                 ), '[]'::json)::jsonb
                 FROM jsonb_array_elements(COALESCE(data -> 'logs', '[]'::jsonb))
                   WITH ORDINALITY AS log_row(log_item, ordinality)
               )
               ELSE (
                 SELECT COALESCE(json_agg(log_row.log_item ORDER BY log_row.ordinality), '[]'::json)::jsonb
                 FROM jsonb_array_elements(COALESCE(data -> 'logs', '[]'::jsonb))
                   WITH ORDINALITY AS log_row(log_item, ordinality)
                 WHERE btrim(COALESCE(log_row.log_item ->> 'id', '')) <> $2
               )
               END,
               true
             ), updated_at = now()
             WHERE id = $1`,
            [stateId, targetId, JSON.stringify(storedLog), plan.mode]
          );
          if (existingBioRecords.length > 0 || bioRecordUpdates.length > 0) {
            if (detachedHistory) {
              if (existingBioRecords.length) {
                const deleted = await client.query(`DELETE FROM app_bio_records WHERE state_id=$1
                  AND record->>'sourceType'='dailyLog' AND btrim(COALESCE(record->>'sourceLogId',''))=$2`, [stateId, targetId]);
                if (deleted.rowCount !== existingBioRecords.length) throw new Error("养护日志关联的鱼只记录已变化");
              }
              await appendHistory(client, stateId, bioRecordUpdates);
            } else await client.query(
              `UPDATE app_state
               SET data = jsonb_set(
                 data,
                 '{bioRecords}',
                 CASE WHEN $3::boolean THEN (
                   SELECT COALESCE(json_agg(bio_row.item ORDER BY bio_row.ordinality), '[]'::json)::jsonb
                   FROM jsonb_array_elements(COALESCE(data -> 'bioRecords', '[]'::jsonb))
                     WITH ORDINALITY AS bio_row(item, ordinality)
                   WHERE NOT (
                     COALESCE(bio_row.item ->> 'sourceType', '') = 'dailyLog'
                     AND btrim(COALESCE(bio_row.item ->> 'sourceLogId', '')) = $2
                   )
                 ) ELSE COALESCE(data -> 'bioRecords', '[]'::jsonb) END || $4::jsonb,
                 true
               ), updated_at = now()
               WHERE id = $1`,
              [stateId, targetId, existingBioRecords.length > 0, JSON.stringify(bioRecordUpdates)]
            );
          }
          if (!detachedHistory) await client.query(
            `UPDATE app_state
             SET data = jsonb_set(
               data,
               '{operationLogs}',
               (
                 SELECT COALESCE(json_agg(entries.entry ORDER BY entries.position), '[]'::json)::jsonb
                 FROM (
                   SELECT $2::jsonb AS entry, 0::bigint AS position
                   UNION ALL
                   SELECT operation_row.operation_item, operation_row.ordinality
                   FROM jsonb_array_elements(COALESCE(data -> 'operationLogs', '[]'::jsonb))
                     WITH ORDINALITY AS operation_row(operation_item, ordinality)
                   WHERE operation_row.ordinality <= $3
                 ) AS entries
               ),
               true
             ), updated_at = now()
             WHERE id = $1`,
            [stateId, JSON.stringify(operationLog), Math.max(0, MAX_OPERATION_LOGS - 1)]
          );
          await client.query("COMMIT");
          sendJson(req, res, 200, {
            ok: true,
            ...(storedLog ? { changedLog: storedLog } : {}),
            ...(plan.deletedLogId ? { deletedLogId: plan.deletedLogId } : {}),
            bioRecordUpdates,
            deletedBioRecordIds,
            operationLog,
          });
        } catch (error) {
          await client?.query("ROLLBACK").catch(() => undefined);
          sendJson(req, res, Number(error?.statusCode ?? 400), {
            ok: false,
            error: clientErrorText(error) || "养护日志保存失败",
            ...(error?.code ? { code: error.code } : {}),
          });
        } finally {
          client?.release();
        }
        return;
      }

      if (url.pathname === "/api/water-quality/settings/save" && req.method === "POST") {
        let client;
        try {
          requireAdminForAuth(req, "仅管理员可以修改水质参数配置");
          const body = JSON.parse(await readBody(req) || "{}");
          const parameters = validateWaterQualityParameters(body.parameters);
          const assignments = Array.isArray(body.assignments) ? body.assignments : [];
          const assignmentByGroupId = new Map(assignments.map(assignment => [String(assignment?.groupId ?? "").trim(),
            [...new Set((Array.isArray(assignment?.parameterIds) ? assignment.parameterIds : []).map(String).filter(Boolean))]]));
          if (assignmentByGroupId.size !== assignments.length || [...assignmentByGroupId.keys()].some(id => !id)) throw new Error("缸组关注项编号无效或重复");
          client = await pool.connect();
          await client.query("BEGIN");
          const { rows } = await client.query(`SELECT data -> 'sites' AS sites, data -> 'personnel' AS personnel,
            data -> 'tankGroups' AS tank_groups, data -> 'systemSettings' AS system_settings
            FROM app_state WHERE id = $1 FOR UPDATE`, [stateId]);
          const row = rows[0] ?? {};
          const state = { sites: row.sites ?? [], personnel: row.personnel ?? [], tankGroups: row.tank_groups ?? [], systemSettings: row.system_settings ?? {} };
          refreshLockedMaintenanceMutationAuth(req, state);
          requireAdminForAuth(req, "仅管理员可以修改水质参数配置");
          const previousParameters = normalizeWaterQualityParameters(state.systemSettings.waterQualityParameters);
          const validIds = new Set(parameters.map(parameter => parameter.id));
          for (const [groupId, ids] of assignmentByGroupId) {
            if (state.tankGroups.filter(group => String(group.id) === groupId).length !== 1) throw new Error("缸组不存在或编号重复");
            if (ids.some(id => !validIds.has(id))) throw new Error("缸组关注项包含无效参数");
          }
          const tankGroups = state.tankGroups.map(group => ({ ...group, waterQualityParameterIds:
            (assignmentByGroupId.get(String(group.id)) ?? waterQualityParameterIdsForGroup(group, previousParameters)).filter(id => validIds.has(id)) }));
          const systemSettings = { ...state.systemSettings, waterQualityParameters: parameters };
          const operationLog = { id: uid("log"), time: new Date().toISOString(), operator: authenticatedOperator(req), module: "后台管理", action: "修改记录",
            detail: `保存水质参数 ${parameters.length} 项，并更新 ${assignmentByGroupId.size} 个缸组的关注项` };
          await client.query("UPDATE app_state SET data = jsonb_set(data, '{systemSettings}', $2::jsonb, true), updated_at = now() WHERE id = $1", [stateId, JSON.stringify(systemSettings)]);
          await client.query("UPDATE app_state SET data = jsonb_set(data, '{tankGroups}', $2::jsonb, true), updated_at = now() WHERE id = $1", [stateId, JSON.stringify(tankGroups)]);
          await client.query(`UPDATE app_state SET data = jsonb_set(data, '{operationLogs}', (
            SELECT COALESCE(json_agg(entries.entry ORDER BY entries.position), '[]'::json)::jsonb FROM (
              SELECT $2::jsonb AS entry, 0::bigint AS position UNION ALL
              SELECT operation_row.operation_item, operation_row.ordinality FROM jsonb_array_elements(COALESCE(data -> 'operationLogs', '[]'::jsonb))
                WITH ORDINALITY AS operation_row(operation_item, ordinality) WHERE operation_row.ordinality <= $3
            ) AS entries), true), updated_at = now() WHERE id = $1`, [stateId, JSON.stringify(operationLog), Math.max(0, MAX_OPERATION_LOGS - 1)]);
          await client.query("COMMIT");
          sendJson(req, res, 200, { ok: true, systemSettings, tankGroups, operationLog });
        } catch (error) {
          await client?.query("ROLLBACK").catch(() => undefined);
          sendJson(req, res, error.statusCode || 400, { ok: false, error: clientErrorText(error) || "水质配置保存失败" });
        } finally { client?.release(); }
        return;
      }

      if (url.pathname === "/api/water-quality-records/save" && req.method === "POST") {
        let client;
        try {
          const body = JSON.parse(await readBody(req) || "{}");
          const input = body.record && typeof body.record === "object" && !Array.isArray(body.record) ? body.record : null;
          const deleteId = String(body.deleteId ?? "").trim();
          if (Boolean(input) === Boolean(deleteId)) throw new Error("请选择新增、修改或删除一项水质记录");
          if (body.createOnly === true && (!input || !String(input.id ?? "").trim())) throw new Error("缺少记录编号，请重新打开记录页面");
          const targetId = deleteId || String(input?.id ?? "").trim() || uid("water");
          if (targetId.length > 160) throw new Error("水质记录编号无效");
          client = await pool.connect();
          await client.query("BEGIN");
          await client.query("SELECT 1 FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
          // Read the compressed state once and keep only the locked target and its
          // array position. No writer can change that position before COMMIT.
          const { rows } = await client.query(`SELECT parts.sites, parts.personnel,
            parts."tankGroups" AS tank_groups, parts."systemSettings" AS system_settings,
            matches.matching_water_records, matches.water_index
            FROM app_state
            CROSS JOIN LATERAL jsonb_to_record(data) AS parts(sites jsonb, personnel jsonb,
              "tankGroups" jsonb, "systemSettings" jsonb, "waterQualityRecords" jsonb)
            CROSS JOIN LATERAL (
              SELECT json_agg(item) AS matching_water_records, (min(ordinality) - 1)::int AS water_index
              FROM jsonb_array_elements(COALESCE(parts."waterQualityRecords", '[]'::jsonb)) WITH ORDINALITY AS records(item, ordinality)
              WHERE btrim(COALESCE(item ->> 'id', '')) = $2
            ) AS matches WHERE id = $1`, [stateId, targetId]);
          const row = rows[0] ?? {};
          const state = { sites: row.sites ?? [], personnel: row.personnel ?? [], tankGroups: row.tank_groups ?? [], systemSettings: row.system_settings ?? {} };
          refreshLockedMaintenanceMutationAuth(req, state);
          const matching = Array.isArray(row.matching_water_records) ? row.matching_water_records : [];
          if (matching.length > 1) throw httpError(409, "水质记录编号重复，请管理员核对后再操作");
          const current = matching[0];
          const mode = deleteId ? "delete" : current && body.createOnly !== true ? "update" : "create";
          requireModulePermissionForAuth(req, "daily", mode);
          if (deleteId && !current) throw httpError(404, "水质记录不存在或已被删除");
          const currentGroup = current ? state.tankGroups.find(group => String(group.id) === String(current.tankGroupId)) : null;
          if (current) requireVisibleSiteForAuth(req, state, normalizeSiteId(current.siteId ?? currentGroup?.siteId), "不能操作未授权场地的水质记录");
          const groupId = String(input?.tankGroupId ?? current?.tankGroupId ?? "").trim();
          if (current?.inheritedTankGroupIds?.length || isLegacyRoomId(state.tankGroups, current?.tankGroupId) || isLegacyRoomId(state.tankGroups, groupId)) {
            throw httpError(409, "继承的历史水质记录仅供查阅，不能新增、修改或删除", "LEGACY_ROOM_HISTORY_READ_ONLY");
          }
          const groups = state.tankGroups.filter(group => String(group.id) === groupId);
          if (!deleteId && groups.length !== 1) throw httpError(404, "缸组不存在或编号重复");
          const group = groups[0] ?? currentGroup;
          const siteId = normalizeSiteId(group?.siteId ?? current?.siteId);
          requireVisibleSiteForAuth(req, state, siteId, "不能操作未授权场地的水质记录");
          if (current && groupId !== String(current.tankGroupId)) throw httpError(409, "不能修改水质记录所属缸组");
          if (input?.siteId && normalizeSiteId(input.siteId) !== siteId) throw httpError(409, "所选缸组不属于当前场地，请重新选择");
          const operator = authenticatedOperator(req);
          const changedRecord = input ? normalizeWaterQualityRecord({ ...input, id: targetId }, {
            parameters: normalizeWaterQualityParameters(state.systemSettings.waterQualityParameters), group, existingRecord: current, operator, siteId,
          }) : null;
          const recordedFromSubTankId = changedRecord?.recordedFromSubTankId;
          if (recordedFromSubTankId) {
            const matches = state.tankGroups.flatMap(item => (item.subTanks ?? []).filter(tank => String(tank.id) === recordedFromSubTankId)).length;
            const historicalSource = String(current?.recordedFromSubTankId || current?.subTankId || "");
            if (matches > 1 || matches === 0 && recordedFromSubTankId !== historicalSource)
              throw httpError(409, "子缸编号不存在或重复，请管理员核对后再记录");
          }
          if (body.createOnly === true && current) {
            const keys = ["measuredAt", "tankGroupId", "values", "notes", "photos", "videos"];
            const empty = key => ["values", "photos", "videos"].includes(key) ? [] : "";
            // PostgreSQL jsonb reorders object keys; retry equality must compare
            // measurement content while retaining the order of value/media arrays.
            const same = isDeepStrictEqual(comparableMaintenanceLocation(current, { forceGroup: true }), comparableMaintenanceLocation(changedRecord, { forceGroup: true })) &&
              keys.every(key => isDeepStrictEqual(current[key] ?? empty(key), changedRecord[key] ?? empty(key)));
            if (!same || String(current.createdBy || current.operator) !== operator) throw httpError(409, "该记录编号已使用且内容不同，请刷新后重新记录");
            await client.query("COMMIT");
            sendJson(req, res, 200, { ok: true, idempotent: true, siteId, tankGroupId: groupId, changedRecord: current });
            return;
          }
          const operationLog = { id: uid("log"), time: new Date().toISOString(), operator, module: "日常管理",
            action: mode === "delete" ? "删除记录" : mode === "update" ? "修改记录" : "添加记录",
            detail: `${mode === "delete" ? "删除" : mode === "update" ? "修改" : "新增"}水质记录（${(changedRecord ?? current).measuredAt}，缸组：${group?.name ?? "已删除缸组"}/${groupId}${(changedRecord ?? current).subTankId ? `，子缸：${(changedRecord ?? current).subTankId}` : ""}，${formatWaterQualityMeasurements((changedRecord ?? current).values)}）` };
          // Merge only the changed arrays. Writing the two keys separately
          // recompresses the entire state and increments its revision twice.
          await client.query(`UPDATE app_state SET data = data || (
            SELECT jsonb_build_object(
              'waterQualityRecords', CASE $4::text
                WHEN 'create' THEN COALESCE(parts."waterQualityRecords", '[]'::jsonb) || jsonb_build_array($3::jsonb)
                WHEN 'update' THEN jsonb_set(parts."waterQualityRecords", ARRAY[$2::int::text], $3::jsonb, false)
                ELSE parts."waterQualityRecords" - $2::int END,
              'operationLogs', jsonb_build_array($5::jsonb) || (
                SELECT COALESCE(jsonb_agg(entry ORDER BY position), '[]'::jsonb)
                FROM jsonb_array_elements(COALESCE(parts."operationLogs", '[]'::jsonb))
                  WITH ORDINALITY AS prior(entry, position) WHERE position <= $6
              )
            ) FROM jsonb_to_record(data) AS parts("waterQualityRecords" jsonb, "operationLogs" jsonb)
          ), updated_at = now() WHERE id = $1`,
            [stateId, row.water_index, JSON.stringify(changedRecord), mode, JSON.stringify(operationLog), Math.max(0, MAX_OPERATION_LOGS - 1)]);
          await client.query("COMMIT");
          sendJson(req, res, 200, { ok: true, siteId, tankGroupId: groupId, ...(changedRecord ? { changedRecord } : { deletedRecordId: deleteId }), operationLog });
        } catch (error) {
          await client?.query("ROLLBACK").catch(() => undefined);
          sendJson(req, res, error.statusCode || 400, { ok: false, error: clientErrorText(error) || "水质记录保存失败" });
        } finally { client?.release(); }
        return;
      }

	  if (url.pathname === "/api/products/delete" && req.method === "POST") {
	    let client;
	    try {
	      const body = JSON.parse(await readBody(req) || "{}");
	      const productId = String(body.productId ?? "").trim();
	      if (!productId) throw new Error("请选择要删除的商品");
	      requireModulePermissionForAuth(req, "products", "delete");

	      client = await pool.connect();
	      await client.query("BEGIN");
	      const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
	      const state = rows[0]?.data ?? {};
	      const products = (Array.isArray(state.products) ? state.products : [])
	        .map(withoutLegacyProductVisibility);
	      const product = products.find((item) => String(item?.id ?? "") === productId);
	      if (!product) {
	        await client?.query("ROLLBACK");
	        sendJson(req, res, 404, { ok: false, error: "商品不存在或已被删除，请刷新后重试" });
	        return;
	      }

	      const operator = authenticatedOperator(req);
	      const disposition = productDeleteDisposition(state, productId, product.name);
	      const archivedAt = new Date().toISOString();
	      const nextProducts = disposition.mode === "archived"
	        ? products.map((item) => String(item?.id ?? "") === productId
	          ? { ...withoutLegacyProductVisibility(item), archivedAt, archivedBy: operator }
	          : item)
	        : products.filter((item) => String(item?.id ?? "") !== productId);
	      const nextOrigins = mergeProductOrigins(state.productOrigins, nextProducts);
	      const nextPublicCatalogPolicy = disposition.mode === "hard"
	        ? prunePublicCatalogPolicyReferences(state.publicCatalogPolicy, {
	          products: nextProducts,
	          species: state.species,
	        })
	        : normalizePublicCatalogPolicy(state.publicCatalogPolicy);
	      const operationLog = {
	        id: uid("log"),
	        time: archivedAt,
	        operator,
	        module: "商品管理",
	        action: disposition.mode === "archived" ? "修改记录" : "删除记录",
	        detail: disposition.mode === "archived"
	          ? `停用商品「${String(product.name ?? productId)}」（关联库存 ${disposition.references.stockCount} 条，订单 ${disposition.references.orderCount} 个）`
	          : `删除商品「${String(product.name ?? productId)}」`,
	      };
	      const nextState = {
	        ...state,
	        products: nextProducts,
	        productOrigins: nextOrigins,
	        publicCatalogPolicy: nextPublicCatalogPolicy,
	        operationLogs: pushOperationLog(state.operationLogs, operationLog),
	      };

	      await client.query(
	        "UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1",
	        [stateId, JSON.stringify(nextState)]
	      );
	      await client.query("COMMIT");
	      sendJson(req, res, 200, {
	        ok: true,
	        products: nextProducts,
	        productOrigins: nextOrigins,
	        publicCatalogPolicy: nextPublicCatalogPolicy,
	        operationLog,
	        mode: disposition.mode,
	        message: disposition.message,
	        references: disposition.references,
	      });
	    } catch (error) {
	      await client?.query("ROLLBACK").catch(() => undefined);
	      sendJson(req, res, 400, { ok: false, error: clientErrorText(error) || "删除商品失败" });
	    } finally {
	      client?.release();
	    }
	    return;
	  }

	  if (url.pathname === "/api/products/upsert" && req.method === "POST") {
    try {
      const body = await readBody(req);
	      const { product, expectedDefaultPrice } = JSON.parse(body);
      const operator = authenticatedOperator(req);
      if (!product || typeof product !== "object") {
        sendJson(req, res, 400, { error: "Missing product" });
        return;
      }
      if (!product.id || !product.speciesId || !product.name || !product.size || !product.origin) {
        sendJson(req, res, 400, { error: "Product id, speciesId, name, size and origin are required" });
        return;
      }
      if (!Number.isFinite(Number(product.defaultPrice)) || !Number.isSafeInteger(Math.round(Number(product.defaultPrice) * 100)) || !(Math.round(Number(product.defaultPrice) * 100) > 0)) {
        sendJson(req, res, 400, { error: "Product defaultPrice must be greater than 0" });
        return;
      }
      const minReturnPriceInput = Number(product.minReturnPrice ?? 0);
      if (!Number.isFinite(minReturnPriceInput) || minReturnPriceInput < 0) {
        sendJson(req, res, 400, { error: "Product minReturnPrice must be a non-negative number" });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
	        const state = rows[0]?.data ?? {};
	        const products = (Array.isArray(state.products) ? state.products : [])
	          .map(withoutLegacyProductVisibility);
	        const productOrigins = Array.isArray(state.productOrigins) ? state.productOrigins : [];
	        const operationLogs = Array.isArray(state.operationLogs) ? state.operationLogs : [];
	        const productExists = products.some((item) => String(item?.id ?? "") === String(product.id ?? ""));
	        requireModulePermissionForAuth(req, "products", productExists ? "update" : "create");
        const matchingProducts = products.filter((item) => String(item?.id ?? "") === String(product.id ?? ""));
        if (matchingProducts.length > 1) throw httpError(409, "商品编号不唯一，无法安全更新库存价格");
        const previousProduct = matchingProducts[0];
        const newDefaultPrice = Math.round((Number(product.defaultPrice) + Number.EPSILON) * 100) / 100;
        const priceChanged = previousProduct && Number(previousProduct.defaultPrice) !== newDefaultPrice;
        if (priceChanged && (expectedDefaultPrice == null || Number(expectedDefaultPrice) !== Number(previousProduct.defaultPrice))) {
          throw httpError(409, "商品默认价已变化或页面版本过旧，请刷新后重新确认价格");
        }

	        const normalizedProduct = await externalizeDataUrls({
          ...withoutLegacyProductVisibility(product),
          name: String(product.name).trim(),
          size: String(product.size).trim(),
          origin: String(product.origin).trim(),
          imageUrl: String(product.imageUrl ?? ""),
          notes: String(product.notes ?? "").trim(),
          defaultPrice: newDefaultPrice,
          minReturnPrice: normalizeMinReturnPrice(minReturnPriceInput),
          commissionRate: 0,
        });
        const exists = products.some((item) => item.id === normalizedProduct.id);
        const nextProducts = exists
          ? products.map((item) => item.id === normalizedProduct.id ? normalizedProduct : item)
          : [...products, normalizedProduct];
        const nextOrigins = mergeProductOrigins(productOrigins, nextProducts);
        const priceSync = previousProduct ? syncProductStockPrices(state, previousProduct, normalizedProduct) : null;
        const operationLog = {
          id: uid("log"),
          time: new Date().toISOString(),
          operator,
          module: "商品管理",
          action: exists ? "修改记录" : "添加记录",
          detail: `${exists ? "修改" : "新增"}商品「${normalizedProduct.name}」${priceChanged ? `；默认价 ${previousProduct.defaultPrice} → ${newDefaultPrice}，同步普通未售跟随库存，保留单独定价及已锁定库存` : ""}`,
        };
	        const nextState = {
	          ...state,
	          products: nextProducts,
	          stock: priceSync ? priceSync.stock : (Array.isArray(state.stock) ? state.stock : []),
	          productOrigins: nextOrigins,
	          operationLogs: pushOperationLog(operationLogs, operationLog),
	        };

        await client.query(
          `UPDATE app_state SET data = $2::jsonb, updated_at = now() WHERE id = $1`,
          [stateId, JSON.stringify(nextState)]
        );
        await client.query("COMMIT");
        const visibleBefore = siteVisibilityFilteredState(state, req.auth?.account);
        const visibleAfter = siteVisibilityFilteredState(nextState, req.auth?.account);
        const visibleStockIds = new Set((visibleAfter.stock ?? []).map(item => String(item.id)));
        const visibleSync = previousProduct ? syncProductStockPrices({ ...state, stock: visibleBefore.stock }, previousProduct, normalizedProduct) : null;
        sendJson(req, res, 200, {
          ok: true,
          product: normalizedProduct,
          pricingSummary: visibleSync?.counts ?? null,
          stockPricingUpdates: (priceSync?.updatedStock ?? []).filter(item => visibleStockIds.has(String(item.id)))
            .map(item => ({ id: item.id, basePrice: item.basePrice, priceMode: item.priceMode, priceOverridden: item.priceOverridden })),
          products: nextProducts,
          productOrigins: nextOrigins,
          operationLog: priceChanged ? { ...operationLog, detail: `修改商品「${normalizedProduct.name}」；默认价 ${previousProduct.defaultPrice} → ${newDefaultPrice}，同步你可见场地 ${visibleSync.counts.priceUpdated} 条普通未售库存，其他价格保留` } : operationLog,
        });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      sendJson(req, res, Number(error?.statusCode ?? 400), { error: `保存商品失败：${clientErrorText(error)}` });
    }
    return;
  }

  sendJson(req, res, 404, { error: "Not found" });
}

async function serveStatic(req, res, url) {
  if (!existsSync(distDir)) {
    sendJson(req, res, 404, {
      error: "No production build found. Run npm run build first, or use npm run dev:local for development.",
    });
    return;
  }

  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const candidate = normalize(join(distDir, requested));
  const filePath = candidate.startsWith(`${distDir}/`) ? candidate : join(distDir, "index.html");
  const finalPath = existsSync(filePath) ? filePath : join(distDir, "index.html");

  try {
    const fileStat = await stat(finalPath);
    if (!fileStat.isFile()) throw new Error("Not a file");
    res.writeHead(200, { "Content-Type": mimeTypes[extname(finalPath)] || "application/octet-stream" });
    await pipeline(createReadStream(finalPath), res);
  } catch {
    sendJson(req, res, 404, { error: "Static file not found" });
  }
}

async function serveUpload(req, res, url) {
  const relative = decodeURIComponent(url.pathname.replace(/^\/uploads\/?/, ""));
  if (
    relative === PERSONNEL_PRIVATE_ATTACHMENT_DIRECTORY ||
    relative.startsWith(`${PERSONNEL_PRIVATE_ATTACHMENT_DIRECTORY}/`) ||
    relative === PAYMENT_EVIDENCE_DIRECTORY ||
    relative.startsWith(`${PAYMENT_EVIDENCE_DIRECTORY}/`) ||
    relative === TRANSFER_PHOTO_DIRECTORY ||
    relative.startsWith(`${TRANSFER_PHOTO_DIRECTORY}/`) ||
    relative === NEW_CUSTOMER_EVIDENCE_DIRECTORY ||
    relative.startsWith(`${NEW_CUSTOMER_EVIDENCE_DIRECTORY}/`) ||
    relative === VIDEO_DERIVATIVE_DIRECTORY ||
    relative.startsWith(`${VIDEO_DERIVATIVE_DIRECTORY}/`)
  ) {
    sendJson(req, res, 404, { error: "Upload file not found" });
    return;
  }
  const candidate = normalize(join(uploadDir, relative));
  if (
    isPersonnelPrivateAttachmentPath(uploadDir, candidate) ||
    isPaymentEvidencePath(uploadDir, candidate) ||
    isNewCustomerEvidencePath(uploadDir, candidate) ||
    isTransferPhotoPath(uploadDir, candidate) ||
    isVideoDerivativePath(uploadDir, candidate)
  ) {
    sendJson(req, res, 404, { error: "Upload file not found" });
    return;
  }
  const finalPath = candidate === uploadDir || candidate.startsWith(`${uploadDir}/`) ? candidate : "";
  if (!finalPath) {
    sendJson(req, res, 404, { error: "Upload file not found" });
    return;
  }

  try {
    const fileStat = await stat(finalPath);
    if (!fileStat.isFile()) throw new Error("Not a file");
    const contentType = safePublicMediaContentType(
      mimeTypes[extname(finalPath)] || mimeForExtension(extname(finalPath)),
      finalPath
    );
    if (!contentType) {
      sendJson(req, res, 415, { error: "Unsupported upload media type" }, {
        "X-Content-Type-Options": "nosniff",
      });
      return;
    }
    if (url.searchParams.get("wechatVideo") === "1" && contentType.startsWith("video/")) {
      let releaseTranscodeSlot = null;
      try {
        releaseTranscodeSlot = await videoTranscodeLimiter.acquire();
        const mp4Buffer = await transcodeVideoToWechatMp4(await readFile(finalPath), contentType, { slotAcquired: true });
        res._logicalResponseBytes = mp4Buffer.length;
        res.writeHead(200, {
          "Content-Type": "video/mp4",
          "Content-Disposition": "inline; filename=\"wechat-video.mp4\"",
          "Cache-Control": "public, max-age=3600",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(mp4Buffer);
      } catch (error) {
        console.warn("Failed to transcode local video", diagnosticCode(error));
        sendJson(req, res, error?.statusCode || 502, { error: clientErrorText(error) || "视频转码失败，请稍后重试" });
      } finally {
        releaseTranscodeSlot?.();
      }
      return;
    }
    const download = url.searchParams.get("download") === "1";
    const requestedName = download
      ? sanitizeAttachmentFilename(url.searchParams.get("filename") || `fishroom-media${extname(finalPath)}`)
      : "";
    const rangeHeader = String(req.headers.range ?? "").trim();
    let start = 0;
    let end = fileStat.size - 1;
    let status = 200;
    if (rangeHeader) {
      const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (!match) {
        res.writeHead(416, { "Content-Range": `bytes */${fileStat.size}`, "Accept-Ranges": "bytes" });
        res.end();
        return;
      }
      if (match[1]) start = Number(match[1]);
      if (match[2]) end = Number(match[2]);
      if (!match[1] && match[2]) {
        const suffixLength = Number(match[2]);
        start = Math.max(0, fileStat.size - suffixLength);
        end = fileStat.size - 1;
      }
      if (
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end < start || start >= fileStat.size
      ) {
        res.writeHead(416, { "Content-Range": `bytes */${fileStat.size}`, "Accept-Ranges": "bytes" });
        res.end();
        return;
      }
      end = Math.min(end, fileStat.size - 1);
      status = 206;
    }
    const contentLength = Math.max(0, end - start + 1);
    res._logicalResponseBytes = req.method === "HEAD" ? 0 : contentLength;
    res.writeHead(status, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=600",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "bytes",
      "Content-Length": String(contentLength),
      ...(status === 206 ? { "Content-Range": `bytes ${start}-${end}/${fileStat.size}` } : {}),
      ...(download ? {
        "Content-Disposition": mediaAttachmentDisposition(requestedName, extname(finalPath) || ".bin"),
      } : {}),
    });
    if (req.method === "HEAD" || contentLength === 0) {
      res.end();
      return;
    }
    createReadStream(finalPath, { start, end }).pipe(res);
  } catch {
    sendJson(req, res, 404, { error: "Upload file not found" });
  }
}

let autoOrderTransitionTimer = null;
let autoOrderTransitionRunning = false;

async function runAutomaticOrderTransitions(reason = "scheduled") {
  if (autoOrderTransitionRunning) return;
  autoOrderTransitionRunning = true;
  let client = null;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const { rows } = await client.query("SELECT data FROM app_state WHERE id = $1 FOR UPDATE", [stateId]);
    const current = normalizePickupShipmentsForState(rows[0]?.data ?? {});
    const result = applyAutomaticOrderTransitions(current);
    if (!result.changed) {
      await client.query("ROLLBACK");
      console.log(`[auto-orders] ${reason}: no changes`);
      return;
    }
    await client.query(
      `INSERT INTO app_state (id, data, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (id)
       DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [stateId, JSON.stringify(result.state)]
    );
    await client.query("COMMIT");
    console.log(
      `[auto-orders] ${reason}: shipped=${result.summary.autoShippedCount}, delivered=${result.summary.autoDeliveredCount}, completed=${result.summary.autoCompletedCount}, paymentBlocked=${result.summary.paymentBlockedCount ?? 0}, notifications=${result.summary.notificationCount ?? 0}`
    );
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => undefined);
    console.error("[auto-orders] failed:", diagnosticCode(error));
  } finally {
    client?.release();
    autoOrderTransitionRunning = false;
  }
}

function scheduleAutomaticOrderTransitions() {
  const delay = msUntilNextChinaTime(4, 0);
  const nextRunAt = new Date(Date.now() + delay).toISOString();
  autoOrderTransitionTimer = setTimeout(async () => {
    await runAutomaticOrderTransitions("daily-04:00");
    scheduleAutomaticOrderTransitions();
  }, delay);
  autoOrderTransitionTimer.unref?.();
  console.log(`[auto-orders] next run at ${nextRunAt} (04:00 Asia/Shanghai)`);
}

const guardCloudTestRequest = createCloudTestRequestGuard({
  enabled: cloudTestEnabled,
  authenticate: async req => {
    if (!bearerTokenFromRequest(req)) return null;
    await ensureSchema();
    return authenticateApiRequest(req);
  },
  sendJson,
});

const runtimeMetrics = createRuntimeMetrics();
if (process.env.NODE_ENV === "production") {
  const summary = setInterval(() => {
    for (const row of runtimeMetrics.drain()) console.info("[api-window]", JSON.stringify(row));
  }, 60_000);
  summary.unref();
}

const server = createServer(async (req, res) => {
  req._requestStartedAt = process.hrtime.bigint();
  const socketBytesAtStart = Number(res.socket?.bytesWritten ?? 0);
  res.once("finish", () => {
    if (req._slowRequestLogged || typeof req._requestStartedAt !== "bigint") return;
    const elapsedMs = Number(process.hrtime.bigint() - req._requestStartedAt) / 1_000_000;
    const path = metricPath(req.url);
    const requestBytes = Number(req.headers?.["content-length"] ?? 0);
    const logicalResponseBytes = Number(res._logicalResponseBytes);
    const responseBytes = Number.isFinite(logicalResponseBytes)
      ? Math.max(0, logicalResponseBytes)
      : Math.max(0, Number(res.socket?.bytesWritten ?? 0) - socketBytesAtStart);
    if (process.env.NODE_ENV === "production") runtimeMetrics.record(path, res.statusCode, elapsedMs, responseBytes, pool.waitingCount);
    if (elapsedMs < 750) return;
    req._slowRequestLogged = true;
    console.warn(
      `[slow-api] method=${req.method ?? ""} path=${path} status=${res.statusCode} ` +
      `durationMs=${elapsedMs.toFixed(1)} requestBytes=${Number.isFinite(requestBytes) ? requestBytes : 0} ` +
      `responseBytes=${responseBytes}`
    );
  });
  try {
    const url = new URL(req.url || "/", "http://localhost");
    if (await guardCloudTestRequest(req, res, url)) return;
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    if (url.pathname.startsWith("/uploads/")) {
      await serveUpload(req, res, url);
      return;
    }

    await serveStatic(req, res, url);
  } catch (error) {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof URIError || error?.code === "ERR_INVALID_URL") {
      sendJson(req, res, 400, { ok: false, error: "请求地址格式不正确" });
      return;
    }
    console.error("[api-error]", metricPath(req.url), diagnosticCode(error));
    sendJson(req, res, 500, { ok: false, error: "服务暂时不可用，请稍后重试" });
  }
});

server.listen(port, host, () => {
  console.log(`Local Fishroom API/static server: http://${host}:${port}`);
  console.log(`PostgreSQL state table: ${pgConfig.database}.app_state`);
  if (process.env.NODE_ENV === "production") {
    void ensureSchema().catch(error => console.error("[startup]", diagnosticCode(error)));
  }
  if (process.env.FISHROOM_DISABLE_BACKGROUND_TASKS === "true") {
    console.log("本地测试环境：已关闭订单自动流转、每周排休和凭证草稿定时清理");
    return;
  }
  scheduleAutomaticOrderTransitions();
  startScheduleRollover({ pool, stateId, ensureSchema,
    report: error => console.error("[schedule-rollover]", diagnosticCode(error)) });
  // A bounded, dedicated cleanup never touches normal uploads or submitted proof.
  const evidenceCleanupTimer = setInterval(() => {
    void cleanupNewCustomerEvidenceDrafts().catch(() => undefined);
    void cleanupPaymentEvidenceDrafts({ pool, stateId, uploadDir }).catch(() => undefined);
  }, 30 * 60 * 1000);
  evidenceCleanupTimer.unref?.();
});
