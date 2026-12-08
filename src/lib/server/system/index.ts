/**
 * Rejestr wyjść systemowych (#193, R-Z1): zamknięta lista funkcji, którymi
 * kod spoza `system/**` sięga do puli systemowej. Każda pozycja to nazwana
 * funkcja async zwracająca dane (Z7 + W2) — bez puli, transakcji i callbacków.
 *
 * Pula (`db-system.ts`) i adapter Better Auth (`auth-adapter.ts`) NIE wychodzą
 * przez rejestr: pierwszą wolno importować tylko w `system/**` (lint), drugą
 * wyłącznie `src/lib/auth.ts` (test skanu importów).
 *
 * Zmiana tej listy = zmiana migawki w __tests__/lib/system-registry.test.ts.
 */
export {
  getActiveTemporaryAccess,
  getUserSalon,
  getUserSalonId,
  hasTemporaryAccess,
  isSalonOwner,
  resolveSalonContext,
  revokeSalonGrantsForUser,
} from "./session";
export type { SalonContext, SalonContextResolution, SalonRole } from "./session";
export { cleanupExpiredTemporaryAccess } from "./cron";
export { checkDatabase, checkSchemaMigrations, pingDatabase } from "./health";
export { clearSignInFailures, consumeAuthRateLimit, reserveAccountSignInAttempt } from "./auth-throttle";
export { cleanupExpiredAuthRecords } from "./auth-retention";
export type { ExpiredAuthCleanupResult } from "./auth-retention";
export { findCredentialPasswordHash } from "./credentials";
export {
  findAccountForEmployeeLink,
  grantTemporaryAccess,
  listSalonGrants,
  revokeTemporaryAccess,
} from "./staff-access";
export type { EmployeeLinkAccount, TemporaryAccessGrant, TemporaryAccessGrantResult } from "./staff-access";
export { cleanupStaleDepositBookings } from "./deposits-cleanup";
export { readSmsProviderDeletionStats, retainSmsNotifications } from "./sms-retention";
export type { SmsProviderDeletionStats, SmsRetentionResult } from "./sms-retention";
export type { StaleDepositCleanupResult } from "./deposits-cleanup";
export { findExpiredVoucherOrders, findSalonsWithExpiredVoucherOrders } from "./vouchers-expiry";
export type { ExpiredVoucherOrderRef, SalonExpiredVoucherOrders } from "./vouchers-expiry";
export { ensurePlansExist } from "./plans";
export { findSalonOwnerEmail } from "./salon-owner";
export { listSalonPlansForAdmin } from "./admin-plans";
export type { AdminPlanSlug, AdminSalonPlanEntry } from "./admin-plans";
export { findPublicSalonIdBySlug, listPublicSalonCatalog, pickFreeSalonSlug } from "./catalog";
export type { PublicSalonCatalogEntry } from "./catalog";
export { seedDemoData } from "./seed";
export type { SeedDemoRefusal, SeedDemoResult } from "./seed";
export {
  claimCronReminder,
  countPushSubscriptions,
  deleteUndeliverablePushSubscriptions,
  findDueAppointmentReminders,
  findDuePushReminders,
  findDueSmsReminders,
  findSalonsWithDueReminders,
  getPendingCronReminders,
  getPushSubscriptionsForUser,
  getUserIdsWithPushSubscriptions,
  markAppointmentRemindersSent,
  markCronRemindersSent,
} from "./notifications";
export type {
  AppointmentReminderCandidate,
  CronReminderKind,
  PendingCronReminder,
  PushReminderCandidate,
  PushSubscriptionForSend,
  ReminderWindow,
  SmsReminderCandidate,
} from "./notifications";
export { resolveWaitingListToken } from "./waiting-list";
export type { WaitingListTokenTarget } from "./waiting-list";
export { findClientAppointmentForUser } from "./client-portal";
export { cleanupVisitLinkTokens, resolveVisitToken } from "./visit-link";
export { resolveConsentConfirmToken, resolveConsentUnsubscribeToken, resolvePhotoLinkToken } from "./consents";
export type { ConsentConfirmTarget, ConsentUnsubscribeTarget, PhotoLinkTarget } from "./consents";
export type { VisitTokenCleanupResult, VisitTokenTarget } from "./visit-link";
export {
  cleanupExpiredVisitPhotoAudit,
  cleanupExpiredVisitPhotos,
  cleanupOrphanedVisitPhotoCopies,
} from "./visit-photos-retention";
export type {
  OrphanedCopyCleanupResult,
  VisitPhotoAuditRetentionResult,
  VisitPhotoRetentionResult,
} from "./visit-photos-retention";
export type { ClientAppointmentForCancel } from "./client-portal";
