import { pgTable, text, timestamp, boolean, jsonb, index, uniqueIndex, integer, bigint } from 'drizzle-orm/pg-core';
const date = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
export const user = pgTable('user', {
  id: text('id').primaryKey(), name: text('name').notNull(), email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false), image: text('image'), pixelAvatar: text('pixel_avatar'),
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  socialOnboardingPending: boolean('social_onboarding_pending').notNull().default(false),
  createdAt: date('created_at').notNull().defaultNow(), updatedAt: date('updated_at').notNull().defaultNow(),
});
export const twoFactor = pgTable('two_factor', {
  id: text('id').primaryKey(), secret: text('secret').notNull(), backupCodes: text('backup_codes').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  verified: boolean('verified').notNull().default(true),
  failedVerificationCount: integer('failed_verification_count').notNull().default(0), lockedUntil: date('locked_until'),
}, t => [uniqueIndex('two_factor_user_idx').on(t.userId)]);
export const session = pgTable('session', {
  id: text('id').primaryKey(), expiresAt: date('expires_at').notNull(), token: text('token').notNull().unique(),
  createdAt: date('created_at').notNull().defaultNow(), updatedAt: date('updated_at').notNull().defaultNow(),
  ipAddress: text('ip_address'), userAgent: text('user_agent'), userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
}, (t) => [index('session_user_idx').on(t.userId)]);
export const account = pgTable('account', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull(), providerId: text('provider_id').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'), refreshToken: text('refresh_token'), idToken: text('id_token'),
  accessTokenExpiresAt: date('access_token_expires_at'), refreshTokenExpiresAt: date('refresh_token_expires_at'), scope: text('scope'), password: text('password'),
  createdAt: date('created_at').notNull().defaultNow(), updatedAt: date('updated_at').notNull().defaultNow(),
}, (t) => [index('account_user_idx').on(t.userId)]);
export const verification = pgTable('verification', {
  id: text('id').primaryKey(), identifier: text('identifier').notNull(), value: text('value').notNull(), expiresAt: date('expires_at').notNull(),
  createdAt: date('created_at').notNull().defaultNow(), updatedAt: date('updated_at').notNull().defaultNow(),
}, (t) => [index('verification_identifier_idx').on(t.identifier)]);
export const jwks = pgTable('jwks', {
  id: text('id').primaryKey(), alg: text('alg'), crv: text('crv'), publicKey: text('public_key').notNull(), privateKey: text('private_key').notNull(), createdAt: date('created_at').notNull(), expiresAt: date('expires_at'),
});
export const oauthClient = pgTable('oauth_client', {
  id: text('id').primaryKey(), clientId: text('client_id').notNull().unique(), clientSecret: text('client_secret'),
  disabled: boolean('disabled'), skipConsent: boolean('skip_consent'), enableEndSession: boolean('enable_end_session'), subjectType: text('subject_type'),
  clientCredentialsScopes: text('client_credentials_scopes').array().default([]), scopes: text('scopes').array(), userId: text('user_id').references(() => user.id, {onDelete:'cascade'}), referenceId: text('reference_id'),
  createdAt: date('created_at'), updatedAt: date('updated_at'), name: text('name'), uri: text('uri'), icon: text('icon'), contacts: text('contacts').array(),
  tos: text('tos'), policy: text('policy'), softwareId: text('software_id'), softwareVersion: text('software_version'), softwareStatement: text('software_statement'),
  redirectUris: text('redirect_uris').array().notNull(), postLogoutRedirectUris: text('post_logout_redirect_uris').array(),
  backchannelLogoutUri: text('backchannel_logout_uri'), backchannelLogoutSessionRequired: boolean('backchannel_logout_session_required'),
  tokenEndpointAuthMethod: text('token_endpoint_auth_method'), grantTypes: text('grant_types').array(), responseTypes: text('response_types').array(),
  applicationType: text('application_type'), jwks: text('jwks'), jwksUri: text('jwks_uri'), clientDiscoveryId: text('client_discovery_id'),
  requirePKCE: boolean('require_pkce'), dpopBoundAccessTokens: boolean('dpop_bound_access_tokens'), metadata: jsonb('metadata'),
});
export const oauthRefreshToken = pgTable('oauth_refresh_token', {
  id: text('id').primaryKey(), token: text('token').notNull().unique(), clientId: text('client_id').notNull().references(() => oauthClient.clientId, {onDelete:'cascade'}),
  sessionId: text('session_id').references(() => session.id, {onDelete:'set null'}), userId: text('user_id').notNull().references(() => user.id, {onDelete:'cascade'}),
  referenceId: text('reference_id'), authorizationCodeId: text('authorization_code_id'), resources: text('resources').array(), requestedUserInfoClaims: text('requested_user_info_claims').array(), scopes: text('scopes').array().notNull(), revoked: date('revoked'), rotatedAt: date('rotated_at'),
  rotationReplayResponse: text('rotation_replay_response'), rotationReplayExpiresAt: date('rotation_replay_expires_at'), authTime: date('auth_time'),
  createdAt: date('created_at').notNull(), expiresAt: date('expires_at').notNull(), confirmation: jsonb('confirmation'),
});
export const oauthAccessToken = pgTable('oauth_access_token', {
  id: text('id').primaryKey(), token: text('token').notNull().unique(), clientId: text('client_id').notNull().references(() => oauthClient.clientId, {onDelete:'cascade'}),
  sessionId: text('session_id').references(() => session.id, {onDelete:'set null'}), refreshId: text('refresh_id').references(() => oauthRefreshToken.id, {onDelete:'set null'}),
  userId: text('user_id').references(() => user.id, {onDelete:'cascade'}), referenceId: text('reference_id'), authorizationCodeId: text('authorization_code_id'), resources: text('resources').array(), requestedUserInfoClaims: text('requested_user_info_claims').array(), scopes: text('scopes').array().notNull(),
  createdAt: date('created_at').notNull(), expiresAt: date('expires_at').notNull(), confirmation: jsonb('confirmation'), revoked: date('revoked'),
});
export const oauthConsent = pgTable('oauth_consent', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => user.id, {onDelete:'cascade'}),
  clientId: text('client_id').notNull().references(() => oauthClient.clientId, {onDelete:'cascade'}), referenceId: text('reference_id'),
  resources: text('resources').array(), scopes: text('scopes').array().notNull(), requestedUserInfoClaims: text('requested_user_info_claims').array(), createdAt: date('created_at').notNull(), updatedAt: date('updated_at').notNull(),
});
export const oauthClientAssertion = pgTable('oauth_client_assertion', { id: text('id').primaryKey(), expiresAt: date('expires_at').notNull() });
// Additional Amate authorization boundary: a client never inherits future workspaces.
export const oauthWorkspaceGrant = pgTable('oauth_workspace_grant', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => user.id, {onDelete:'cascade'}),
  clientId: text('client_id').notNull(), workspaceIds: jsonb('workspace_ids').$type<string[]>().notNull(),
  createdAt: date('created_at').notNull().defaultNow(), updatedAt: date('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('oauth_workspace_grant_user_client').on(t.userId, t.clientId)]);
export const rateLimit = pgTable('rate_limit', {
  id: text('id').primaryKey(), key: text('key').notNull().unique(), count: integer('count').notNull(), lastRequest: bigint('last_request', {mode:'number'}).notNull(),
});
export const oauthResource = pgTable('oauth_resource', {
  id: text('id').primaryKey(), identifier: text('identifier').notNull().unique(), name: text('name').notNull(),
  accessTokenTtl: integer('access_token_ttl'), refreshTokenTtl: integer('refresh_token_ttl'), signingAlgorithm: text('signing_algorithm'), signingKeyId: text('signing_key_id'),
  allowedScopes: text('allowed_scopes').array(), customClaims: jsonb('custom_claims'), dpopBoundAccessTokensRequired: boolean('dpop_bound_access_tokens_required').default(false),
  disabled: boolean('disabled').default(false), createdAt: date('created_at'), updatedAt: date('updated_at'), policyVersion: integer('policy_version').default(1), metadata: jsonb('metadata'),
});
export const oauthClientResource = pgTable('oauth_client_resource', {
  id: text('id').primaryKey(), clientId: text('client_id').notNull().references(() => oauthClient.clientId,{onDelete:'cascade'}),
  resourceId: text('resource_id').notNull().references(() => oauthResource.identifier,{onDelete:'cascade'}), metadata: jsonb('metadata'), createdAt: date('created_at'),
}, (t) => [uniqueIndex('oauth_client_resource_pair').on(t.clientId,t.resourceId)]);
