import { sql } from "drizzle-orm";
import {
  bigint, boolean, check, foreignKey, index, integer, jsonb, pgEnum, pgTable,
  text, timestamp, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

import { user as authUser } from "./auth-schema.ts";

const id = () => uuid("id").defaultRandom().primaryKey();
const instant = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => instant("created_at").notNull().defaultNow();
const businessId = () => uuid("business_id").notNull().references(() => businesses.id);

export const direction = pgEnum("message_direction", ["inbound", "outbound"]);
export const deliveryStatus = pgEnum("delivery_status", ["queued", "sent", "delivered", "read", "failed"]);
export const documentStatus = pgEnum("document_status", ["pending", "processing", "ready", "failed"]);
export const appointmentStatus = pgEnum("appointment_status", ["requested", "confirmed", "completed", "cancelled"]);

export const businesses = pgTable("businesses", {
  whatsappSuspended: boolean("whatsapp_suspended").notNull().default(false),
  whatsappServiceEpoch: integer("whatsapp_service_epoch").notNull().default(0),
  whatsappServiceChangedAt: instant("whatsapp_service_changed_at"),
  createdAt: createdAt(),
  id: id(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull(),
  description: text("description"),
  localInferenceEnabled: boolean("local_inference_enabled"),
  whatsappSetup: jsonb("whatsapp_setup").$type<{ accountId: string; phoneNumberId: string }>(),
}).enableRLS();

export const users = pgTable("users", {
  createdAt: createdAt(),
  id: id(),
  identityIssuer: text("identity_issuer").notNull(),
  identitySubject: text("identity_subject").notNull(),
  homeBusinessId: uuid("home_business_id").references(() => businesses.id),
}, (t) => [
  unique().on(t.identityIssuer, t.identitySubject),
]).enableRLS();

export const permissions = pgTable("permissions", {
  key: text("key").primaryKey(),
});

export const roles = pgTable("roles", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  name: text("name").notNull(),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.name),
]).enableRLS();

export const rolePermissions = pgTable("role_permissions", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  roleId: uuid("role_id").notNull(),
  permissionKey: text("permission_key").notNull().references(() => permissions.key),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.roleId, t.permissionKey),
  foreignKey({
    name: "role_permissions_role_tenant_fk",
    columns: [t.businessId, t.roleId],
    foreignColumns: [roles.businessId, roles.id],
  }),
]).enableRLS();

export const memberships = pgTable("business_memberships", {
  displayName: text("display_name"),
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  userId: uuid("user_id").notNull().references(() => users.id),
  roleId: uuid("role_id").notNull(),
  active: boolean("active").notNull().default(true),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.userId),
  index().on(t.userId),
  foreignKey({
    name: "business_memberships_role_tenant_fk",
    columns: [t.businessId, t.roleId],
    foreignColumns: [roles.businessId, roles.id],
  }),
]).enableRLS();

export const locations = pgTable("business_locations", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull(),
  address: text("address"),
}, (t) => [
  unique().on(t.businessId, t.id),
]).enableRLS();

export const agents = pgTable("agents", {
  accessGeneration: integer("access_generation").notNull().default(0),
  publishedVersion: integer("published_version"),
  testedVersion: integer("tested_version"),
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
}, (t) => [
  unique().on(t.businessId, t.id),
]).enableRLS();

export const agentConfigurations = pgTable("agent_configurations", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  agentId: uuid("agent_id").notNull(),
  version: integer("version").notNull(),
  identity: text("identity").notNull(),
  instructions: text("instructions").notNull(),
  tone: text("tone"),
  languages: text("languages").array().notNull().default(sql`ARRAY[]::text[]`),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.agentId, t.version),
  check("agent_configuration_positive_version", sql`${t.version} > 0`),
  foreignKey({
    name: "agent_configurations_agent_tenant_fk",
    columns: [t.businessId, t.agentId],
    foreignColumns: [agents.businessId, agents.id],
  }),
]).enableRLS();

export const toolDefinitions = pgTable("tool_definitions", {
  key: text("key").primaryKey(),
  description: text("description").notNull(),
});

export const agentTools = pgTable("agent_tools", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  agentId: uuid("agent_id").notNull(),
  toolKey: text("tool_key").notNull().references(() => toolDefinitions.key),
  enabled: boolean("enabled").notNull().default(false),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.agentId, t.toolKey),
  foreignKey({
    name: "agent_tools_agent_tenant_fk",
    columns: [t.businessId, t.agentId],
    foreignColumns: [agents.businessId, agents.id],
  }),
]).enableRLS();

export const channelConnections = pgTable("channel_connections", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  provider: text("provider").notNull(),
  externalAccountId: text("external_account_id").notNull(),
  credentialRef: text("credential_ref"),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.provider, t.externalAccountId),
  unique().on(t.credentialRef),
  check("channel_credential_is_reference", sql`${t.credentialRef} ~ ('^agentflow/channels/' || ${t.businessId}::text || '/' || ${t.id}::text || '$')`),
]).enableRLS();

export const whatsappChannelCredentials = pgTable("whatsapp_channel_credentials", {
  channelId: uuid("channel_id").primaryKey(),
  businessId: businessId(),
  encryptedKey: text("encrypted_key"),
  keyVersion: text("key_version"),
}, (t) => [
  foreignKey({ name: "whatsapp_credential_channel_tenant_fk", columns: [t.businessId, t.channelId],
    foreignColumns: [channelConnections.businessId, channelConnections.id] }),
  check("whatsapp_credential_envelope", sql`(${t.encryptedKey} is null) = (${t.keyVersion} is null)`),
]).enableRLS();

export const whatsappInboundEvents = pgTable("whatsapp_inbound_events", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  channelId: uuid("channel_id").notNull(),
  providerMessageId: text("provider_message_id").notNull(),
  sender: text("sender").notNull(),
  body: text("body").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
}, (t) => [
  unique().on(t.businessId, t.channelId, t.providerMessageId),
  foreignKey({
    name: "whatsapp_inbound_channel_tenant_fk",
    columns: [t.businessId, t.channelId],
    foreignColumns: [channelConnections.businessId, channelConnections.id],
  }),
]).enableRLS();

export const agentChannels = pgTable("agent_channels", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  agentId: uuid("agent_id").notNull(),
  channelId: uuid("channel_id").notNull(),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.agentId, t.channelId),
  foreignKey({
    name: "agent_channels_agent_tenant_fk",
    columns: [t.businessId, t.agentId],
    foreignColumns: [agents.businessId, agents.id],
  }),
  foreignKey({
    name: "agent_channels_channel_tenant_fk",
    columns: [t.businessId, t.channelId],
    foreignColumns: [channelConnections.businessId, channelConnections.id],
  }),
]).enableRLS();

export const customers = pgTable("customers", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  name: text("name"),
}, (t) => [
  unique().on(t.businessId, t.id),
]).enableRLS();

export const customerIdentities = pgTable("customer_identities", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  customerId: uuid("customer_id").notNull(),
  channelId: uuid("channel_id").notNull(),
  externalCustomerId: text("external_customer_id").notNull(),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.channelId, t.externalCustomerId),
  foreignKey({
    name: "customer_identities_customer_tenant_fk",
    columns: [t.businessId, t.customerId],
    foreignColumns: [customers.businessId, customers.id],
  }),
  foreignKey({
    name: "customer_identities_channel_tenant_fk",
    columns: [t.businessId, t.channelId],
    foreignColumns: [channelConnections.businessId, channelConnections.id],
  }),
]).enableRLS();

export const conversations = pgTable("conversations", {
  automationEpoch: integer("automation_epoch").notNull().default(0),
  agentVersion: integer("agent_version"),
  needsHuman: boolean("needs_human").notNull().default(false),
  testMode: boolean("test_mode").notNull().default(false),
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  customerId: uuid("customer_id").notNull(),
  channelId: uuid("channel_id").notNull(),
  agentId: uuid("agent_id"),
  closedAt: instant("closed_at"),
}, (t) => [
  index("conversations_open_inbox_idx").on(t.businessId, t.createdAt, t.id)
    .where(sql`${t.closedAt} is null and ${t.agentVersion} is not null`),
  index("conversations_assistant_history_idx").on(t.businessId, t.agentId, t.createdAt, t.id)
    .where(sql`${t.agentVersion} is not null`),
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.id, t.channelId),
  foreignKey({ columns: [t.businessId, t.agentId, t.channelId], foreignColumns: [agentChannels.businessId, agentChannels.agentId, agentChannels.channelId], name: "conversation_agent_channel_fk" }),
  foreignKey({
    name: "conversations_customer_tenant_fk",
    columns: [t.businessId, t.customerId],
    foreignColumns: [customers.businessId, customers.id],
  }),
  foreignKey({
    name: "conversations_channel_tenant_fk",
    columns: [t.businessId, t.channelId],
    foreignColumns: [channelConnections.businessId, channelConnections.id],
  }),
]).enableRLS();

export const whatsappCustomerPreferences = pgTable("whatsapp_customer_preferences", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  customerId: uuid("customer_id").notNull(),
  channelId: uuid("channel_id").notNull(),
  agentId: uuid("agent_id").notNull(),
  language: text("language").notNull(),
  reviewedBy: uuid("reviewed_by").notNull(),
  expiresAt: instant("expires_at").notNull(),
}, (t) => [
  index("whatsapp_customer_preferences_expiry_idx").on(t.businessId, t.expiresAt, t.id),
  unique("whatsapp_customer_preference_scope").on(t.businessId, t.customerId, t.channelId, t.agentId),
  foreignKey({ name: "wa_preference_customer_tenant_fk", columns: [t.businessId, t.customerId],
    foreignColumns: [customers.businessId, customers.id] }),
  foreignKey({ name: "wa_preference_agent_channel_fk", columns: [t.businessId, t.agentId, t.channelId],
    foreignColumns: [agentChannels.businessId, agentChannels.agentId, agentChannels.channelId] }),
  foreignKey({ name: "wa_preference_reviewer_tenant_fk", columns: [t.businessId, t.reviewedBy],
    foreignColumns: [memberships.businessId, memberships.id] }),
  check("wa_preference_language", sql`${t.language} ~ '^[a-z]{2,8}(-[a-z0-9]{1,8}){0,5}$'`),
]).enableRLS();

export const messages = pgTable("messages", {
  accessGeneration: integer("access_generation").notNull().default(0),
  knowledgeIndexes: integer("knowledge_indexes").array(),
  staffMembershipId: uuid("staff_membership_id"),
  usage: jsonb("usage"),
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  conversationId: uuid("conversation_id").notNull(),
  channelId: uuid("channel_id").notNull(),
  externalMessageId: text("external_message_id"),
  direction: direction("direction").notNull(),
  body: text("body"),
  occurredAt: instant("occurred_at").notNull().defaultNow(),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.channelId, t.externalMessageId),
  foreignKey({ columns: [t.businessId, t.conversationId, t.channelId], foreignColumns: [conversations.businessId, conversations.id, conversations.channelId], name: "message_conversation_channel_fk" }),
  foreignKey({ columns: [t.businessId, t.staffMembershipId], foreignColumns: [memberships.businessId, memberships.id], name: "message_staff_tenant_fk" }),
  index().on(t.businessId, t.conversationId, t.occurredAt),
]).enableRLS();

export const assistantLearningSignals = pgTable("assistant_learning_signals", {
  id: id(),
  businessId: businessId(),
  sourceMessageId: uuid("source_message_id").notNull(),
  createdAt: createdAt(),
  kind: text("kind").notNull(),
  review: text("review").notNull().default("pending"),
  reviewedBy: uuid("reviewed_by"),
  reviewedAt: instant("reviewed_at"),
}, (t) => [
  unique("assistant_signal_source_kind").on(t.businessId, t.sourceMessageId, t.kind),
  foreignKey({ name: "assistant_signal_source_tenant_fk", columns: [t.businessId, t.sourceMessageId], foreignColumns: [messages.businessId, messages.id] }),
  foreignKey({ name: "assistant_signal_reviewer_tenant_fk", columns: [t.businessId, t.reviewedBy], foreignColumns: [memberships.businessId, memberships.id] }),
  check("assistant_signal_kind", sql`${t.kind} = 'possible_knowledge_gap'`),
  check("assistant_signal_review", sql`${t.review} in ('pending','confirmed','dismissed')`),
  index().on(t.businessId, t.review, t.createdAt),
]).enableRLS();

export const whatsappAiAttempts = pgTable("whatsapp_ai_attempts", {
  sourceMessageId: uuid("source_message_id").primaryKey(),
  businessId: businessId(),
  createdAt: createdAt(),
  agentId: uuid("agent_id").notNull(),
  model: text("model").notNull(),
  state: text("state", { enum: ["running", "finished", "uncertain"] }).notNull(),
  leaseUntil: instant("lease_until").notNull(),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  providerRequestId: text("provider_request_id"),
  priceVersion: text("price_version"),
  inputRate: bigint("input_rate_micros_per_million", { mode: "number" }),
  outputRate: bigint("output_rate_micros_per_million", { mode: "number" }),
  reservedCost: bigint("reserved_cost_micros", { mode: "number" }),
  estimatedCost: bigint("estimated_cost_micros", { mode: "number" }),
}, (t) => [
  foreignKey({ name: "whatsapp_ai_source_tenant_fk", columns: [t.businessId, t.sourceMessageId], foreignColumns: [messages.businessId, messages.id] }),
  foreignKey({ name: "whatsapp_ai_agent_tenant_fk", columns: [t.businessId, t.agentId], foreignColumns: [agents.businessId, agents.id] }),
  check("whatsapp_ai_provider_request_id", sql`${t.providerRequestId} ~ '^req_[A-Za-z0-9]{1,123}$'`),
  check("whatsapp_ai_attempt_state", sql`${t.state} in ('running','finished','uncertain')`),
  index().on(t.businessId, t.state, t.leaseUntil),
  index("whatsapp_ai_attempts_business_created_at_idx").on(t.businessId, t.createdAt),
  index("whatsapp_ai_uncertain_cost_cursor_idx").on(t.businessId, t.createdAt, t.sourceMessageId)
    .where(sql`${t.state} = 'uncertain' and ${t.estimatedCost} is null`),
]).enableRLS();

export const whatsappOutbox = pgTable("whatsapp_outbox", {
  messageId: uuid("message_id").primaryKey(),
  businessId: businessId(),
  sourceMessageId: uuid("source_message_id"),
  preferenceId: uuid("preference_id"),
  preferenceExpiresAt: instant("preference_expires_at"),
  createdAt: createdAt(),
  state: text("state", { enum: ["queued", "uncertain", "accepted", "blocked"] }).notNull().default("queued"),
}, (t) => [
  foreignKey({
    name: "whatsapp_outbox_message_tenant_fk",
    columns: [t.businessId, t.messageId],
    foreignColumns: [messages.businessId, messages.id],
  }),
  unique("whatsapp_outbox_source_unique").on(t.businessId, t.sourceMessageId),
  foreignKey({
    name: "whatsapp_outbox_source_tenant_fk",
    columns: [t.businessId, t.sourceMessageId],
    foreignColumns: [messages.businessId, messages.id],
  }),
  check("whatsapp_outbox_preference_snapshot", sql`(${t.preferenceId} is null and ${t.preferenceExpiresAt} is null)
    or (${t.sourceMessageId} is not null and ${t.preferenceId} is not null and ${t.preferenceExpiresAt} is not null)`),
  check("whatsapp_outbox_state", sql`${t.state} in ('queued','uncertain','accepted','blocked')`),
  index().on(t.businessId, t.state, t.createdAt),
]).enableRLS();

export const messageDeliveryEvents = pgTable("message_delivery_events", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  messageId: uuid("message_id").notNull(),
  status: deliveryStatus("status").notNull(),
  occurredAt: instant("occurred_at").notNull(),
  providerEventId: text("provider_event_id"),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.messageId, t.providerEventId),
  index().on(t.businessId, t.messageId, t.occurredAt),
  foreignKey({
    name: "message_delivery_events_message_tenant_fk",
    columns: [t.businessId, t.messageId],
    foreignColumns: [messages.businessId, messages.id],
  }),
]).enableRLS();

export const conversationAssignments = pgTable("conversation_assignments", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  conversationId: uuid("conversation_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  endedAt: instant("ended_at"),
}, (t) => [
  unique().on(t.businessId, t.id),
  uniqueIndex("one_current_conversation_assignment").on(t.businessId, t.conversationId).where(sql`${t.endedAt} IS NULL`),
  index().on(t.businessId, t.membershipId),
  foreignKey({
    name: "conversation_assignments_conversation_tenant_fk",
    columns: [t.businessId, t.conversationId],
    foreignColumns: [conversations.businessId, conversations.id],
  }),
  foreignKey({
    name: "conversation_assignments_membership_tenant_fk",
    columns: [t.businessId, t.membershipId],
    foreignColumns: [memberships.businessId, memberships.id],
  }),
]).enableRLS();

export const knowledgeDocuments = pgTable("knowledge_documents", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  title: text("title").notNull(),
  sourceRef: text("source_ref").notNull(),
  catalogueItems: jsonb("catalogue_items").$type<{ sku: string; name: string; description: string }[]>(),
  disconnectedAt: instant("disconnected_at"),
  libraryKey: uuid("library_key"),
  retiredThrough: integer("retired_through").notNull().default(0),
  revision: integer("revision"),
  body: text("body"),
  status: documentStatus("status").notNull().default("pending"),
  processedAt: instant("processed_at"),
}, (t) => [
  unique().on(t.businessId, t.id),
  index().on(t.businessId, t.status),
  unique("workspace_fact_revision").on(t.businessId, t.libraryKey, t.revision),
]).enableRLS();

export const agentKnowledge = pgTable("agent_knowledge", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  agentId: uuid("agent_id").notNull(),
  documentId: uuid("document_id").notNull(),
}, (t) => [
  unique().on(t.businessId, t.id),
  unique().on(t.businessId, t.agentId, t.documentId),
  foreignKey({
    name: "agent_knowledge_agent_tenant_fk",
    columns: [t.businessId, t.agentId],
    foreignColumns: [agents.businessId, agents.id],
  }),
  foreignKey({
    name: "agent_knowledge_document_tenant_fk",
    columns: [t.businessId, t.documentId],
    foreignColumns: [knowledgeDocuments.businessId, knowledgeDocuments.id],
  }),
]).enableRLS();

export const appointments = pgTable("appointments", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  customerId: uuid("customer_id").notNull(),
  locationId: uuid("location_id").notNull(),
  status: appointmentStatus("status").notNull().default("requested"),
  startsAt: instant("starts_at").notNull(),
  endsAt: instant("ends_at").notNull(),
  timezone: text("timezone").notNull(),
}, (t) => [
  unique().on(t.businessId, t.id),
  check("appointment_time_order", sql`${t.endsAt} > ${t.startsAt}`),
  index().on(t.businessId, t.locationId, t.startsAt),
  foreignKey({
    name: "appointments_customer_tenant_fk",
    columns: [t.businessId, t.customerId],
    foreignColumns: [customers.businessId, customers.id],
  }),
  foreignKey({
    name: "appointments_location_tenant_fk",
    columns: [t.businessId, t.locationId],
    foreignColumns: [locations.businessId, locations.id],
  }),
]).enableRLS();

export const appointmentStatusEvents = pgTable("appointment_status_events", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  appointmentId: uuid("appointment_id").notNull(),
  status: appointmentStatus("status").notNull(),
  occurredAt: instant("occurred_at").notNull().defaultNow(),
}, (t) => [
  unique().on(t.businessId, t.id),
  index().on(t.businessId, t.appointmentId, t.occurredAt),
  foreignKey({
    name: "appointment_status_events_appointment_tenant_fk",
    columns: [t.businessId, t.appointmentId],
    foreignColumns: [appointments.businessId, appointments.id],
  }),
]).enableRLS();

export const auditEvents = pgTable("audit_events", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  membershipId: uuid("membership_id"),
  action: text("action").notNull(),
  targetId: uuid("target_id"),
}, (t) => [
  unique().on(t.businessId, t.id),
  index().on(t.businessId, t.createdAt),
  index("audit_events_whatsapp_ai_hour_idx").on(t.businessId, t.createdAt)
    .where(sql`${t.action} = 'whatsapp.automation.attempt'`),
  foreignKey({
    name: "audit_events_membership_tenant_fk",
    columns: [t.businessId, t.membershipId],
    foreignColumns: [memberships.businessId, memberships.id],
  }),
]).enableRLS();

export const workspaceInvitations = pgTable("workspace_invitations", {
  id: id(),
  businessId: businessId(),
  createdAt: createdAt(),
  email: text("email").notNull(),
  role: text("role").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: instant("expires_at").notNull(),
  status: text("status").notNull().default("pending"),
}, t => [
  unique().on(t.businessId, t.email),
  check("invitation_role", sql`${t.role} in ('Viewer','Assistant manager')`),
  check("invitation_status", sql`${t.status} in ('pending','accepted','declined','revoked')`),
]).enableRLS();

export const catalogueRefreshes = pgTable("catalogue_refreshes", {
  id: id(),
  businessId: businessId(),
  documentId: uuid("document_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  sourceRevision: integer("source_revision").notNull(),
  previousItems: jsonb("previous_items").notNull(),
  previousImport: instant("previous_import").notNull(),
  createdAt: createdAt(),
  added: integer("added").notNull(),
  changed: integer("changed").notNull(),
  removed: integer("removed").notNull(),
}, t => [
  unique().on(t.businessId, t.documentId, t.sourceRevision),
  foreignKey({ name: "catalogue_refresh_source_fk", columns: [t.businessId, t.documentId], foreignColumns: [knowledgeDocuments.businessId, knowledgeDocuments.id] }),
  foreignKey({ name: "catalogue_refresh_actor_fk", columns: [t.businessId, t.membershipId], foreignColumns: [memberships.businessId, memberships.id] }),
]).enableRLS();

// Platform authority is independent of business membership.
export const platformAdmins = pgTable("platform_admins", {
  userId: text("user_id").primaryKey().references(() => authUser.id, { onDelete: "cascade" }),
  grantedAt: instant("granted_at").notNull().defaultNow(),
});

export const platformAiCredentials = pgTable("platform_ai_credentials", {
  provider: text("provider").primaryKey(),
  encryptedKey: text("encrypted_key"),
  keyVersion: text("key_version"),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (t) => [
  check("platform_ai_credential_envelope", sql`(${t.encryptedKey} is null) = (${t.keyVersion} is null)`),
]);

export const platformAiCredentialEvents = pgTable("platform_ai_credential_events", {
  id: id(),
  actorSubject: text("actor_subject").notNull(),
  provider: text("provider").notNull(),
  operation: text("operation").notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.createdAt)]);

export const managedWorkspaceProvisions = pgTable("managed_workspace_provisions", {
  requestId: uuid("request_id").primaryKey(),
  businessId: uuid("business_id").notNull(),
  ownerSubject: text("owner_subject").notNull(),
  adminSubject: text("admin_subject").notNull(),
  createdAt: createdAt(),
}, (t) => [unique().on(t.businessId), index().on(t.createdAt)]);

export const managedWorkspaceServiceEvents = pgTable("managed_workspace_service_events", {
  id: id(),
  businessId: uuid("business_id").notNull().references(() => managedWorkspaceProvisions.businessId),
  actorSubject: text("actor_subject").notNull(),
  suspended: boolean("suspended").notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.businessId, t.createdAt)]);

export const managedWhatsAppRegistrationEvents = pgTable("managed_whatsapp_registration_events", {
  id: id(),
  businessId: uuid("business_id").notNull().references(() => managedWorkspaceProvisions.businessId),
  channelId: uuid("channel_id").notNull(),
  actorSubject: text("actor_subject").notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.businessId, t.createdAt)]);

export const siteIdentityImages = pgTable("site_identity_images", {
  digest: text("digest").primaryKey(),
  png: text("png").notNull(),
});

export const siteIdentityVersions = pgTable("site_identity_versions", {
  version: integer("version").primaryKey(),
  actorId: text("actor_id").notNull(),
  createdAt: createdAt(),
  name: text("name").notNull(),
  tagline: text("tagline").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  socialTitle: text("social_title").notNull().default(""),
  socialDescription: text("social_description").notNull().default(""),
  images: jsonb("images").notNull().default({}),
});
