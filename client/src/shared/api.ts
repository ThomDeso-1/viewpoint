/** Thin wrapper around fetch for the Viewpoint Receipts API. */

const BASE = '/api';

async function request<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'include',
    headers: {
      ...(opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...((opts.headers as Record<string, string>) ?? {}),
    },
    ...opts,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));

    if (res.status === 401 && path !== '/auth/login') {
      // Redirect to login unless we're already there
      if (!window.location.pathname.startsWith('/login') && !window.location.pathname.startsWith('/setup')) {
        window.location.href = '/login';
      }
    }

    throw new Error(body.error || `Request failed: ${res.status}`);
  }

  return res.json();
}

// ── Auth ──

export interface AuthStatus {
  authenticated: boolean;
  needsSetup: boolean;
  needsOnboarding: boolean;
  /** Whether the OHIP HCV integration is switched on. Off by default — every
   *  OHIP surface stays hidden until the ministry integration is certified. */
  ohipEnabled: boolean;
  /** Password-free mode (single-Mac install): always signed in, so there
   *  is nothing to sign out of — the UI hides Sign out. */
  passwordFree?: boolean;
}

export function getAuthStatus(): Promise<AuthStatus> {
  return request('/auth/status');
}

export function login(password: string): Promise<{ success: boolean }> {
  return request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function setup(password: string): Promise<{ success: boolean }> {
  return request('/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function logout(): Promise<{ success: boolean }> {
  return request('/auth/logout', { method: 'POST' });
}

// ── Receipts ──

export interface ReceiptRow {
  id: string;
  primary_image: string;
  additional_images: string;
  /** The date printed on the receipt once read; the upload time until then. */
  receipt_date: string;
  capture_date: string;
  month_folder: string;
  /** captured (being read) → extracted → reviewed (checked); needsAttention = couldn't read. */
  status: string;
  vendor: string | null;
  summary: string | null;
  total_amount: number | null;
  tax_amount: number | null;
  currency: string;
  extracted_json: string | null;
  wave_txn_id: string | null;
  last_error: string | null;
  retry_count: number;
  image_hash: string | null;
  /** Claude's 'high' | 'medium' | 'low'; null until read. */
  confidence: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReceiptGroup {
  month: string;
  receipts: ReceiptRow[];
}

export interface ReceiptSummary {
  /** Uploaded, still being read by Claude. */
  processing: number;
  /** Read at medium/low confidence and not yet checked. */
  toCheck: number;
  /** Claude couldn't read them. */
  unreadable: number;
}

export function listReceipts(params?: { search?: string; status?: string }): Promise<ReceiptGroup[]> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.status) qs.set('status', params.status);
  const q = qs.toString();
  return request(`/receipts${q ? '?' + q : ''}`);
}

export function getReceipt(id: string): Promise<ReceiptRow> {
  return request(`/receipts/${id}`);
}

export function deleteReceipt(id: string): Promise<{ deleted: boolean }> {
  return request(`/receipts/${id}`, { method: 'DELETE' });
}

export function uploadImages(files: File[]): Promise<ReceiptRow[]> {
  const form = new FormData();
  files.forEach((f) => form.append('images', f));
  return request('/receipts', { method: 'POST', body: form });
}

export function getReceiptSummary(): Promise<ReceiptSummary> {
  return request('/receipts/summary');
}

/** The cloud folder receipts are stored in, chosen on the Receipts screen. */
export interface CloudStorageStatus {
  options: { id: string; label: string }[];
  enabled: boolean;
  selectedId: string | null;
  /** Receipts that haven't reached the chosen location yet. */
  waiting: number;
  error: string | null;
}

export function getCloudStorage(): Promise<CloudStorageStatus> {
  return request('/receipts/cloud-storage');
}

export function setCloudStorage(id: string | null): Promise<CloudStorageStatus> {
  return request('/receipts/cloud-storage', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
}

/**
 * Stable link to a receipt's photo, by id — survives the file being
 * re-filed on disk. `download` saves it under its on-disk name.
 */
export function receiptImageUrl(id: string, opts: { download?: boolean; page?: number } = {}): string {
  const qs = new URLSearchParams();
  if (opts.page && opts.page > 1) qs.set('page', String(opts.page));
  if (opts.download) qs.set('download', '1');
  const q = qs.toString();
  return `/api/receipts/${id}/image${q ? '?' + q : ''}`;
}

// ── Settings ──

export interface Settings {
  /** True when every external service is a local fake. */
  demoMode?: boolean;
  hasClaudeKey: boolean;
  claudeKeyPreview: string | null;
  hasWaveToken: boolean;
  waveTokenPreview: string | null;
  waveBusinessId: string;
  waveBusinessName: string;
  waveSalesTaxId: string;
  isOnboarded: boolean;
  /** Whether the Outlook / Microsoft 365 connection (mail + calendar) is set up. */
  microsoftConnected: boolean;
}

export function getSettings(): Promise<Settings> {
  return request('/settings');
}

// ── Extraction ──

export function extractReceipt(id: string): Promise<ReceiptRow> {
  return request(`/receipts/${id}/extract`, { method: 'POST' });
}

// ── Review / Update ──

export function updateReceipt(
  id: string,
  data: {
    receipt_date?: string;
    vendor?: string;
    summary?: string;
    total_amount?: number | null;
    tax_amount?: number | null;
    currency?: string;
    status?: string;
  },
): Promise<ReceiptRow> {
  return request(`/receipts/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// ── Duplicates ──

export function checkDuplicates(id: string): Promise<{ warnings: string[] }> {
  return request(`/receipts/${id}/duplicates`);
}

// ── Settings validation ──

export function validateClaudeKey(apiKey: string): Promise<{ valid: boolean; error?: string }> {
  return request('/settings/validate-claude-key', {
    method: 'POST',
    body: JSON.stringify({ apiKey }),
  });
}

export function validateWaveToken(
  token: string,
): Promise<{ valid: boolean; businesses?: { id: string; name: string; isPersonal: boolean }[]; error?: string }> {
  return request('/settings/validate-wave-token', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export function getWaveTaxes(): Promise<{ id: string; name: string; rate: number }[]> {
  return request('/settings/wave/taxes');
}

export function getWaveHealth(): Promise<{ healthy: boolean; reason?: string }> {
  return request('/settings/wave/health');
}

export interface HealthStatus {
  claudeConfigured: boolean;
  claudeHealthy: boolean | null;
  waveConfigured: boolean;
  waveHealthy: boolean | null;
}

export function getHealthStatus(): Promise<HealthStatus> {
  return request('/settings/health');
}

export function markOnboarded(): Promise<{ success: boolean }> {
  return request('/settings/onboard', { method: 'POST' });
}

// ── Onboarding wizard: save credentials ──

export function saveClaudeKey(apiKey: string): Promise<{ success: boolean }> {
  return request('/settings/claude-key', {
    method: 'POST',
    body: JSON.stringify({ apiKey }),
  });
}

export function saveWaveConnection(data: {
  token: string;
  businessId: string;
  businessName: string;
}): Promise<{ success: boolean }> {
  return request('/settings/wave-connection', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/** Default sales tax applied to exam invoice line items ('' = none). */
export function saveWaveSalesTax(salesTaxId: string): Promise<{ success: boolean }> {
  return request('/settings/wave-sales-tax', {
    method: 'POST',
    body: JSON.stringify({ salesTaxId }),
  });
}

// ── Exams: patients, schedule, exam requests ──

export type FollowupMode = 'off' | 'remind' | 'followup';

/** What kind of client a record is — shown as "Clients" in the app (migration 011). */
export type ClientType = 'patient' | 'customer' | 'business';

export interface Patient {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  has_health_card: boolean;
  /** Masked for display — the API never returns the full number. */
  health_card_masked: string | null;
  health_card_version: string | null;
  wave_customer_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  /** Recall preference. off = never surface; remind = show when due; followup = show + offer a recall email. */
  followup_mode: FollowupMode;
  /** Operator's explicit follow-up date ('YYYY-MM-DD'); overrides the computed one. */
  followup_date_override: string | null;
  followup_dismissed_at: string | null;
  followup_last_emailed_at: string | null;
  client_type: ClientType;
  address: string | null;
  /** Set by an import when another client has the same name; cleared by "Not a duplicate". */
  possible_duplicate_of: string | null;
}

/** Derived recall view for one patient (see server/exams/followups.ts). */
export interface PatientFollowup {
  last_appointment_at: string | null;
  /** Next booked appointment, not yet had — shown as "Current appointment". */
  current_appointment_at: string | null;
  /** 'YYYY-MM-DD', or null when there's no history and no override. */
  followup_date: string | null;
  followup_source: 'booked' | 'override' | 'computed' | null;
  due: boolean;
  last_emailed_at: string | null;
}

export interface FollowupDue {
  patient_id: string;
  full_name: string;
  email: string | null;
  mode: FollowupMode;
  last_appointment_at: string | null;
  followup_date: string;
  followup_last_emailed_at: string | null;
}

export interface EligibilityCheck {
  id: string;
  checked_at: string;
  date_of_service: string | null;
  is_eligible: boolean | null;
  response_code: string | null;
  response_description: string | null;
  error: string | null;
  /** 'mock' until ministry conformance testing is complete. */
  mode: string;
}

export interface Appointment {
  id: string;
  patient_id: string | null;
  /** Graph event id — set once the appointment is mirrored from / to Outlook. */
  ms_event_id: string | null;
  /** Deep link to open the event in Outlook. */
  web_link: string | null;
  /** 1 for a recurring occurrence / series master — read-only in the app. */
  is_recurring: number;
  sync_state: string;
  starts_at: string;
  ends_at: string | null;
  title: string | null;
  location: string | null;
  status: string;
  source: string;
  patient?: Patient | null;
  eligibility?: EligibilityCheck | null;
}

export interface CalendarSyncStatus {
  connected: boolean;
  calendarId: string;
  lastSyncedAt: string | null;
}

export interface ExamRequestExtraction {
  patient_name: string | null;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  health_card_masked: string | null;
  health_card_version: string | null;
  requested_date: string | null;
  requested_time: string | null;
  reason: string | null;
  /** Verbatim "Status" / "OHIP status" column from the schedule file, or null.
   *  Advisory — what the file said, not a live eligibility check. */
  coverage_status: string | null;
  /** Merged notes for this patient — schedule row plus any notes that name them. */
  notes: string | null;
  confidence: number;
}

/** How the schedule's coverage_status reads once interpreted (see server/exams/coverage-status.ts). */
export type CoverageClass = 'covered' | 'not_covered' | 'private_pay' | 'unknown';

export interface ExamRequestReminder {
  id: string;
  status: string;
  channel: string;
  scheduled_for: string;
  /** Hours before the appointment the reminder is set to send. */
  lead_hours: number | null;
  subject: string | null;
  body: string | null;
  sent_at: string | null;
  last_error: string | null;
  /** Only a still-pending reminder can be rescheduled from the card. */
  editable: boolean;
}

export interface ExamRequestInvoice {
  id: string;
  status: string;
  amount: number | null;
  currency: string;
  wave_invoice_id: string | null;
  wave_invoice_url: string | null;
  invoice_number: string | null;
  last_error: string | null;
  line_items: InvoiceLineItem[];
  /** Only a local draft can be edited; once in Wave, Wave owns it. */
  editable: boolean;
}

export interface ExamRequest {
  id: string;
  status: string;
  received_at: string;
  /** 'file' for a scanned folder file; 'gmail' for a legacy imported email. */
  source: 'file' | 'gmail';
  /** Card header, e.g. `sept-bookings.xlsx — patient 3`. */
  source_label: string | null;
  /** True if a slice of the source record was retained. Fetch it with
   *  getExamRequestSource() — it is PHI and access is audited. */
  has_source: boolean;
  extraction: ExamRequestExtraction | null;
  /** Interpretation of extraction.coverage_status, for colouring the pill. */
  coverage_class: CoverageClass;
  last_error: string | null;
  retry_count: number;
  patient: Patient | null;
  appointment: Appointment | null;
  eligibility: EligibilityCheck | null;
  reminder: ExamRequestReminder | null;
  invoice: ExamRequestInvoice | null;
}

export interface ExamRequestCounts {
  counts: Record<string, number>;
  hcvMode: string;
  sourceFolderConfigured: boolean;
  filesWithErrors: number;
}

export function getExamRequests(all = false): Promise<ExamRequest[]> {
  return request(`/exams/exam-requests${all ? '?all=true' : ''}`);
}

export function getExamRequest(id: string): Promise<ExamRequest> {
  return request(`/exams/exam-requests/${id}`);
}

/** The retained slice of the source record. Reading it is audited server-side. */
export function getExamRequestSource(id: string): Promise<{ body: string | null }> {
  return request(`/exams/exam-requests/${id}/source`);
}

export function getExamRequestCounts(): Promise<ExamRequestCounts> {
  return request('/exams/exam-requests/counts');
}

export function scanExamRequests(): Promise<{ success: boolean; created: number }> {
  return request('/exams/exam-requests/poll', { method: 'POST' });
}

export interface FolderTestResult {
  ok: boolean;
  error?: string;
  fileCount?: number;
  byExtension?: Record<string, number>;
  sampleNames?: string[];
  tooLarge?: string[];
}

export function testExamSourceFolder(sourceFolder: string): Promise<FolderTestResult> {
  return request('/settings/exams/test-folder', {
    method: 'POST',
    body: JSON.stringify({ sourceFolder }),
  });
}

export function approveExamRequest(id: string): Promise<{
  success: boolean;
  invoice: { created: boolean; error: string | null };
  reminder: { scheduled: boolean; error: string | null };
  request: ExamRequest;
}> {
  return request(`/exams/exam-requests/${id}/approve`, { method: 'POST' });
}

export function rejectExamRequest(id: string): Promise<{ success: boolean }> {
  return request(`/exams/exam-requests/${id}/reject`, { method: 'POST' });
}

/** Override the reminder send time for one request (hours before the appointment). */
export function updateExamReminder(
  id: string,
  leadHours: number,
): Promise<{ success: boolean; request: ExamRequest }> {
  return request(`/exams/exam-requests/${id}/reminder`, {
    method: 'PUT',
    body: JSON.stringify({ leadHours }),
  });
}

export function retryExamRequest(id: string): Promise<{ success: boolean }> {
  return request(`/exams/exam-requests/${id}/retry`, { method: 'POST' });
}

export function getPatients(): Promise<(Patient & { followup: PatientFollowup })[]> {
  return request('/exams/patients');
}

export function getPatient(
  id: string,
): Promise<
  Patient & {
    appointments: Appointment[];
    eligibility_history: EligibilityCheck[];
    followup: PatientFollowup | null;
    possible_duplicate: { id: string; full_name: string } | null;
  }
> {
  return request(`/exams/patients/${id}`);
}

export function updatePatient(id: string, fields: Partial<Patient> & { health_card_number?: string | null }) {
  return request<Patient>(`/exams/patients/${id}`, {
    method: 'PUT',
    body: JSON.stringify(fields),
  });
}

// ── Wave customer import (server/exams/wave-import.ts) ──

export interface WaveImportStatus {
  waveConfigured: boolean;
  /** When "Verify import" last passed; null until it has. */
  verifiedAt: string | null;
  lastImportAt: string | null;
}

export interface WaveImportClientRef {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  client_type: ClientType;
}

export interface WaveImportPreview {
  previewId: string;
  fetched: number;
  archived: number;
  counts: { new: number; link: number; update: number; unchanged: number; nameMatch: number };
  newByType: Record<ClientType, number>;
  newClients: { waveId: string; name: string; email: string | null; client_type: ClientType }[];
  links: { waveId: string; waveName: string; email: string | null; client: WaveImportClientRef }[];
  nameMatches: {
    waveId: string;
    waveName: string;
    email: string | null;
    phone: string | null;
    client: WaveImportClientRef;
  }[];
}

export type NameMatchDecision = 'separate' | 'link' | 'skip';

export interface WaveImportResult {
  created: number;
  linked: number;
  updated: number;
  flagged: number;
  skipped: number;
}

export function getWaveImportStatus(): Promise<WaveImportStatus> {
  return request('/exams/wave-import/status');
}

/** Reads one customer from Wave to prove the query's field names. Writes nothing. */
export function verifyWaveImport(): Promise<{ ok: boolean; error?: string; totalCount?: number | null }> {
  return request('/exams/wave-import/verify', { method: 'POST' });
}

/** Reads every Wave customer and says what an import would do. Writes nothing. */
export function previewWaveImport(): Promise<WaveImportPreview> {
  return request('/exams/wave-import/preview', { method: 'POST' });
}

export function applyWaveImport(
  previewId: string,
  decisions: Record<string, NameMatchDecision>,
): Promise<WaveImportResult> {
  return request('/exams/wave-import/apply', {
    method: 'POST',
    body: JSON.stringify({ previewId, decisions }),
  });
}

// ── Patient recall / follow-ups ──

export function getFollowupsDue(): Promise<{ due: FollowupDue[] }> {
  return request('/exams/followups');
}

export function getFollowupDraft(id: string): Promise<{ to: string; subject: string; body: string }> {
  return request(`/exams/patients/${id}/followup/draft`);
}

export function sendFollowupEmail(
  id: string,
  body: { subject: string; body: string },
): Promise<{ followup: PatientFollowup }> {
  return request(`/exams/patients/${id}/followup/email`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function dismissFollowup(id: string): Promise<{ followup: PatientFollowup }> {
  return request(`/exams/patients/${id}/followup/dismiss`, { method: 'POST' });
}

export function snoozeFollowup(id: string, months = 1): Promise<{ followup: PatientFollowup }> {
  return request(`/exams/patients/${id}/followup/snooze`, {
    method: 'POST',
    body: JSON.stringify({ months }),
  });
}

/** What the check-eligibility routes return (camelCase — not the snake_case DTO). */
export interface EligibilityOutcome {
  checkId: string;
  isEligible: boolean | null;
  responseCode: string | null;
  responseDescription: string | null;
  mode: string;
  error: string | null;
  checkedAt: string;
  /** True when a recent stored result was returned instead of a fresh ministry call. */
  reused?: boolean;
}

export function checkPatientEligibility(
  id: string,
  body: { appointmentId?: string; dateOfService?: string; force?: boolean } = {},
): Promise<EligibilityOutcome> {
  return request(`/exams/patients/${id}/check-eligibility`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** With a range, returns every appointment (any status) that starts within it; without, the upcoming non-cancelled ones. */
export function getAppointments(from?: string, to?: string): Promise<Appointment[]> {
  const qs = from && to ? `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` : '';
  return request(`/exams/appointments${qs}`);
}

export function getCalendarSyncStatus(): Promise<CalendarSyncStatus> {
  return request('/exams/calendar/status');
}

export function syncCalendarNow(): Promise<
  CalendarSyncStatus & { ok: boolean; pulled: number }
> {
  return request('/exams/calendar/sync', { method: 'POST' });
}

export function checkAppointmentEligibility(id: string, force = false): Promise<EligibilityOutcome> {
  return request(`/exams/appointments/${id}/check-eligibility`, {
    method: 'POST',
    body: JSON.stringify({ force }),
  });
}

// ── Microsoft connection (Outlook mail + calendar) ──

export interface MicrosoftStatus {
  configured: boolean;
  connected: boolean;
  redirectUri: string;
  accountLabel: string | null;
  scope: string | null;
  expiresAt: string | null;
}

export function getMicrosoftStatus(): Promise<MicrosoftStatus> {
  return request('/microsoft/status');
}

/** Point the app at a different Azure app registration (no secret — public client). */
export function saveMicrosoftCredentials(body: {
  clientId: string;
  tenant?: string;
}): Promise<{ success: boolean; redirectUri: string }> {
  return request('/microsoft/credentials', { method: 'POST', body: JSON.stringify(body) });
}

export function disconnectMicrosoft(): Promise<{ success: boolean }> {
  return request('/microsoft/disconnect', { method: 'POST' });
}

// ── Invoice line items ──

export interface InvoiceLineItem {
  description: string;
  quantity: number;
  unitPrice: number;
  productId?: string | null;
  accountId?: string | null;
  salesTaxId?: string | null;
}

export function updateInvoiceLineItems(
  examRequestId: string,
  lineItems: InvoiceLineItem[],
): Promise<{ success: boolean; request: ExamRequest }> {
  return request(`/exams/exam-requests/${examRequestId}/invoice`, {
    method: 'PUT',
    body: JSON.stringify({ line_items: lineItems }),
  });
}

// ── Appointments (manual entry + linking) ──

export function createAppointment(body: {
  startsAt: string;
  endsAt?: string | null;
  title?: string | null;
  location?: string | null;
  patientId?: string | null;
}): Promise<Appointment> {
  return request('/exams/appointments', { method: 'POST', body: JSON.stringify(body) });
}

export function updateAppointment(
  id: string,
  body: {
    startsAt?: string;
    endsAt?: string | null;
    title?: string | null;
    location?: string | null;
    patientId?: string | null;
  },
): Promise<{ appointment: Appointment; conflict?: boolean }> {
  return request(`/exams/appointments/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
}

/** Tombstones the appointment in Outlook and keeps the local row (status: cancelled). */
export function cancelAppointment(id: string): Promise<{ appointment: Appointment }> {
  return request(`/exams/appointments/${id}/cancel`, { method: 'POST' });
}

export function deleteAppointment(id: string): Promise<{ success: boolean }> {
  return request(`/exams/appointments/${id}`, { method: 'DELETE' });
}

export function linkPatientToAppointment(
  appointmentId: string,
  patientId: string,
): Promise<{ success: boolean }> {
  return request(`/exams/appointments/${appointmentId}/link-patient`, {
    method: 'POST',
    body: JSON.stringify({ patientId }),
  });
}

// ── Audit log ──

export interface AuditEntry {
  id: number;
  at: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  detail: string | null;
  ip: string | null;
}

export function getAuditLog(limit = 200): Promise<AuditEntry[]> {
  return request(`/exams/audit?limit=${limit}`);
}

/** Whether the audit-log hash chain is intact (detects an edited/deleted row). */
export function verifyAuditChain(): Promise<{ ok: boolean; brokenAtId: number | null }> {
  return request('/exams/audit/verify');
}

// ── Exams configuration ──

export interface ExamSettings {
  sourceFolder: string;
  sourceFolderExists: boolean;
  minConfidence: number;
  businessName: string;
  businessTimezone: string;
  reminderLeadHours: number;
  examFeeAmount: number;
  waveIncomeAccountId: string;
  waveServiceProductId: string;
  /** False until a service product or income account is chosen. */
  invoicingReady: boolean;
}

export function getExamSettings(): Promise<ExamSettings> {
  return request('/settings/exams');
}

export function saveExamSettings(body: Partial<ExamSettings>): Promise<{ success: boolean }> {
  return request('/settings/exams', { method: 'POST', body: JSON.stringify(body) });
}

export interface WaveInvoiceTargets {
  income: { id: string; name: string }[];
  products: { id: string; name: string; unitPrice: number | null }[];
}

export function getWaveInvoiceTargets(): Promise<WaveInvoiceTargets> {
  return request('/settings/wave/income-accounts');
}

// ── Patient email templates ──

export type EmailTemplateKind = 'reminder' | 'followup';

export interface EmailTemplate {
  subject: string;
  body: string;
}

export interface TemplatePlaceholder {
  token: string;
  description: string;
}

export interface EmailTemplatesResponse {
  templates: Record<EmailTemplateKind, EmailTemplate & { customised: boolean }>;
  defaults: Record<EmailTemplateKind, EmailTemplate>;
  placeholders: Record<EmailTemplateKind, TemplatePlaceholder[]>;
}

export function getEmailTemplates(): Promise<EmailTemplatesResponse> {
  return request('/settings/exams/email-templates');
}

export function saveEmailTemplate(
  kind: EmailTemplateKind,
  template: EmailTemplate,
): Promise<{ success: boolean; template: EmailTemplate; customised: boolean }> {
  return request('/settings/exams/email-templates', {
    method: 'POST',
    body: JSON.stringify({ kind, ...template }),
  });
}

export function resetEmailTemplate(
  kind: EmailTemplateKind,
): Promise<{ success: boolean; template: EmailTemplate; customised: boolean }> {
  return request('/settings/exams/email-templates', {
    method: 'POST',
    body: JSON.stringify({ kind, reset: true }),
  });
}

// ── OHIP configuration ──

export interface OhipSettings {
  mode: 'mock' | 'conformance' | 'production';
  privateKeyPath: string;
  certificatePath: string;
  caCertPath: string;
  username: string;
  mohId: string;
  /** Secrets and PEM contents are never returned — only whether they are set. */
  hasPassword: boolean;
  hasConformanceKey: boolean;
  hasPrivateKey: boolean;
  hasCertificate: boolean;
  hasCaCert: boolean;
  endpoint: string;
}

export function getOhipSettings(): Promise<OhipSettings> {
  return request('/settings/ohip');
}

export function saveOhipSettings(
  body: Partial<OhipSettings> & {
    password?: string;
    conformanceKey?: string;
    /** PEM contents pasted/uploaded in the app; the server stores them and sets the paths. */
    privateKeyPem?: string;
    certificatePem?: string;
    caCertPem?: string;
  },
): Promise<{ success: boolean; mode: string }> {
  return request('/settings/ohip', { method: 'POST', body: JSON.stringify(body) });
}

export function testOhipConnection(body: { healthCardNumber?: string; versionCode?: string } = {}): Promise<{
  ok: boolean;
  checked?: 'configuration' | 'live';
  message?: string;
  isEligible?: boolean;
  responseCode?: string;
  responseDescription?: string;
  error?: string;
}> {
  return request('/settings/ohip/test', { method: 'POST', body: JSON.stringify(body) });
}
