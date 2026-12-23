--
-- PostgreSQL database dump
--

\restrict gytoWNSI4GKujcAkGKhO9Xnz1Dt8Mbp0D014NMJE3OmMF8PIELSjIOYhtxDfH3S

-- Dumped from database version 16.16
-- Dumped by pg_dump version 16.16

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;


--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: account_aliases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_aliases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    email character varying(255) NOT NULL,
    reply_to character varying(255),
    signature text,
    created_at timestamp with time zone DEFAULT now(),
    signature_id uuid,
    trusted_authserv_id text
);


--
-- Name: address_books; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.address_books (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text DEFAULT 'Personal'::text NOT NULL,
    description text,
    color text,
    sync_token text DEFAULT (gen_random_uuid())::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ai_codex_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_codex_credentials (
    singleton boolean DEFAULT true NOT NULL,
    encrypted_payload text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_codex_credentials_singleton_check CHECK (singleton)
);


--
-- Name: ai_codex_device_flows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_codex_device_flows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    admin_user_id uuid NOT NULL,
    session_hash character(64) NOT NULL,
    device_auth_id_enc text,
    user_code_enc text,
    authorization_code_enc text,
    code_verifier_enc text,
    interval_ms integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    next_poll_at timestamp with time zone NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    failure_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT ai_codex_device_flows_interval_ms_check CHECK (((interval_ms >= 1000) AND (interval_ms <= 60000))),
    CONSTRAINT ai_codex_device_flows_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'polling'::text, 'authorized'::text, 'completed'::text, 'cancelled'::text, 'expired'::text, 'failed'::text])))
);


--
-- Name: api_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name character varying(60) NOT NULL,
    token_hash character varying(64) NOT NULL,
    scopes jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_used_at timestamp with time zone,
    last_used_ip character varying(45),
    confirmed_with character varying(10) NOT NULL,
    oidc_provider_id uuid,
    CONSTRAINT api_tokens_confirmed_with_check CHECK (((confirmed_with)::text = ANY (ARRAY[('password'::character varying)::text, ('totp'::character varying)::text, ('oidc'::character varying)::text])))
);


--
-- Name: auth_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_events (
    id bigint NOT NULL,
    event_type character varying(30) NOT NULL,
    username character varying(120),
    user_id uuid,
    ip character varying(45),
    success boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    actor_username character varying(120)
);


--
-- Name: auth_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auth_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auth_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auth_events_id_seq OWNED BY public.auth_events.id;


--
-- Name: block_list; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.block_list (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    email_address character varying(500) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: caldav_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.caldav_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    server_url text NOT NULL,
    username text NOT NULL,
    password text NOT NULL,
    interval_min integer DEFAULT 15 NOT NULL,
    last_sync_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    calendar_addresses text[] DEFAULT '{}'::text[] NOT NULL
);


--
-- Name: calendar_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    calendar_id uuid NOT NULL,
    user_id uuid NOT NULL,
    href text NOT NULL,
    etag text,
    uid text,
    ical text NOT NULL,
    range_start timestamp with time zone NOT NULL,
    range_end timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: calendar_invite_replies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_invite_replies (
    user_id uuid NOT NULL,
    uid text NOT NULL,
    recurrence_id text DEFAULT ''::text NOT NULL,
    sequence integer DEFAULT 0 NOT NULL,
    partstat text NOT NULL,
    summary text,
    answered_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: calendars; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendars (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    url text NOT NULL,
    name text NOT NULL,
    server_color text,
    color text,
    visible boolean DEFAULT true NOT NULL,
    read_only boolean DEFAULT false NOT NULL,
    ctag text,
    display_name text,
    ignored boolean DEFAULT false NOT NULL
);


--
-- Name: category_list_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.category_list_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    source_type character varying(20) NOT NULL,
    value text NOT NULL,
    label character varying(200),
    resolved_domains text[],
    last_fetched_at timestamp with time zone,
    fetch_ok boolean,
    fetch_error text,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT category_list_sources_source_type_check CHECK (((source_type)::text = ANY (ARRAY[('manual'::character varying)::text, ('builtin'::character varying)::text, ('url'::character varying)::text])))
);


--
-- Name: contact_group_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_group_members (
    group_id uuid NOT NULL,
    contact_id uuid NOT NULL
);


--
-- Name: contact_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    address_book_id uuid NOT NULL,
    uid text NOT NULL,
    name text NOT NULL,
    source text DEFAULT 'local'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT contact_groups_source_check CHECK ((source = ANY (ARRAY['local'::text, 'category'::text])))
);


--
-- Name: contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    address_book_id uuid NOT NULL,
    user_id uuid NOT NULL,
    uid text NOT NULL,
    vcard text,
    etag text DEFAULT (gen_random_uuid())::text NOT NULL,
    display_name text,
    first_name text,
    last_name text,
    primary_email text,
    emails jsonb DEFAULT '[]'::jsonb NOT NULL,
    phones jsonb DEFAULT '[]'::jsonb NOT NULL,
    organization text,
    notes text,
    photo_data text,
    is_auto boolean DEFAULT false NOT NULL,
    send_count integer DEFAULT 0 NOT NULL,
    last_sent timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: email_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    email_address character varying(255) NOT NULL,
    color character varying(7) DEFAULT '#6366f1'::character varying NOT NULL,
    protocol character varying(20) DEFAULT 'imap'::character varying NOT NULL,
    imap_host character varying(255),
    imap_port integer DEFAULT 993,
    imap_tls boolean DEFAULT true,
    smtp_host character varying(255),
    smtp_port integer DEFAULT 587,
    smtp_tls character varying(20) DEFAULT 'STARTTLS'::character varying,
    auth_user character varying(255),
    auth_pass text,
    oauth_provider character varying(50),
    oauth_access_token text,
    oauth_refresh_token text,
    oauth_token_expiry timestamp with time zone,
    enabled boolean DEFAULT true,
    last_sync timestamp with time zone,
    sync_error text,
    created_at timestamp with time zone DEFAULT now(),
    sort_order integer DEFAULT 0,
    folder_mappings jsonb DEFAULT '{}'::jsonb NOT NULL,
    imap_skip_tls_verify boolean DEFAULT false NOT NULL,
    signature text,
    sender_name character varying(255),
    categorization_enabled boolean DEFAULT false NOT NULL,
    oauth_public_client boolean DEFAULT false NOT NULL,
    include_in_unified_inbox boolean DEFAULT true NOT NULL,
    smtp_auth_user character varying(255),
    smtp_auth_pass text,
    auto_cc_addresses text[] DEFAULT '{}'::text[] NOT NULL,
    auto_bcc_addresses text[] DEFAULT '{}'::text[] NOT NULL,
    signature_enabled boolean DEFAULT true NOT NULL,
    icon character varying(32),
    oauth_client_id character varying(255),
    oauth_tenant_id character varying(255),
    sync_error_code character varying(64),
    notifications_muted boolean DEFAULT false NOT NULL,
    signature_id uuid
);


--
-- Name: COLUMN email_accounts.auto_cc_addresses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_accounts.auto_cc_addresses IS 'Addresses the composer pre-fills as removable Cc recipients on mail from this account and its aliases. Never added by the server. ''{}'' = none.';


--
-- Name: COLUMN email_accounts.auto_bcc_addresses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_accounts.auto_bcc_addresses IS 'Addresses the composer pre-fills as removable Bcc recipients on mail from this account and its aliases. Never added by the server. ''{}'' = none.';


--
-- Name: email_otp_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_otp_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    code_hash character varying(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: folder_status_revision; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.folder_status_revision
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: folders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.folders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    path character varying(500) NOT NULL,
    name character varying(255) NOT NULL,
    delimiter character varying(10),
    total_count integer DEFAULT 0,
    unread_count integer DEFAULT 0,
    special_use character varying(50),
    updated_at timestamp with time zone DEFAULT now(),
    uid_validity bigint,
    highest_modseq numeric(20,0),
    no_select boolean DEFAULT false NOT NULL,
    server_total_count bigint,
    server_unread_count bigint,
    server_uid_next bigint,
    server_uid_validity bigint,
    server_highest_modseq numeric(20,0),
    server_counts_at timestamp with time zone,
    server_count_revision bigint,
    status_attempt_revision bigint,
    status_attempted_at timestamp with time zone,
    status_error text,
    status_synced_uid_next bigint,
    status_synced_uid_validity bigint,
    status_synced_modseq numeric(20,0),
    status_synced_at timestamp with time zone,
    status_sync_attempted_at timestamp with time zone
);


--
-- Name: inbox_rule_forwards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inbox_rule_forwards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rule_id uuid NOT NULL,
    message_id uuid NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    CONSTRAINT inbox_rule_forwards_status_check CHECK (((status)::text = ANY (ARRAY[('pending'::character varying)::text, ('sent'::character varying)::text])))
);


--
-- Name: inbox_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inbox_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid,
    name character varying(255) DEFAULT ''::character varying NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    stop_processing boolean DEFAULT false NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    condition_logic character varying(3) DEFAULT 'AND'::character varying NOT NULL,
    conditions jsonb DEFAULT '[]'::jsonb NOT NULL,
    actions jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: integration_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_config (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    provider character varying(50) NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email character varying(255) NOT NULL,
    token character varying(64) NOT NULL,
    created_by uuid NOT NULL,
    used_by uuid,
    used_at timestamp with time zone,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: mail_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mail_invites (
    message_id uuid NOT NULL,
    account_id uuid NOT NULL,
    parts jsonb NOT NULL,
    ical text,
    method text,
    uid text,
    sequence integer,
    range_end timestamp with time zone,
    read_at timestamp with time zone
);


--
-- Name: messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    uid bigint NOT NULL,
    folder character varying(500) DEFAULT 'INBOX'::character varying NOT NULL,
    message_id character varying(500),
    subject text,
    from_name character varying(500),
    from_email character varying(500),
    to_addresses jsonb DEFAULT '[]'::jsonb,
    cc_addresses jsonb DEFAULT '[]'::jsonb,
    date timestamp with time zone,
    snippet text,
    body_text text,
    body_html text,
    is_read boolean DEFAULT false,
    is_starred boolean DEFAULT false,
    is_deleted boolean DEFAULT false NOT NULL,
    has_attachments boolean DEFAULT false,
    attachments jsonb DEFAULT '[]'::jsonb,
    flags jsonb DEFAULT '[]'::jsonb,
    synced_at timestamp with time zone DEFAULT now(),
    reply_to jsonb DEFAULT '[]'::jsonb,
    in_reply_to text,
    thread_references text,
    thread_id text,
    read_changed_at timestamp with time zone,
    star_changed_at timestamp with time zone,
    normalized_subject text GENERATED ALWAYS AS (lower(TRIM(BOTH FROM regexp_replace(regexp_replace(regexp_replace(COALESCE(subject, ''::text), '^(re|fw|fwd|aw|sv|vs|tr|wg|ant|antw|ref|rif|ynt|odp|vb|atb)[[:space:]]*:[[:space:]]*'::text, ''::text, 'i'::text), '^(re|fw|fwd|aw|sv|vs|tr|wg|ant|antw|ref|rif|ynt|odp|vb|atb)[[:space:]]*:[[:space:]]*'::text, ''::text, 'i'::text), '^(re|fw|fwd|aw|sv|vs|tr|wg|ant|antw|ref|rif|ynt|odp|vb|atb)[[:space:]]*:[[:space:]]*'::text, ''::text, 'i'::text)))) STORED,
    search_vector tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, ((((((COALESCE(subject, ''::text) || ' '::text) || (COALESCE(from_name, ''::character varying))::text) || ' '::text) || (COALESCE(from_email, ''::character varying))::text) || ' '::text) || COALESCE(snippet, ''::text)))) STORED,
    thread_key text GENERATED ALWAYS AS (COALESCE(thread_id, (id)::text)) STORED,
    is_bulk boolean,
    category character varying(50),
    list_unsubscribe text,
    list_unsubscribe_post text,
    unsubscribed_at timestamp with time zone,
    delivery_addresses jsonb,
    snippet_attempted_at timestamp with time zone,
    sender_email character varying(500),
    sender_name character varying(500),
    forwarded_from_email character varying(500),
    forwarded_from_name character varying(500),
    forwarded_via character varying(100),
    bcc_addresses jsonb,
    provider_msgid text,
    reaction_parts jsonb,
    reaction_emoji text,
    sender_verified boolean
);


--
-- Name: oidc_providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oidc_providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(255) NOT NULL,
    slug character varying(100) NOT NULL,
    issuer_url character varying(500) NOT NULL,
    client_id character varying(500) NOT NULL,
    client_secret text NOT NULL,
    scopes character varying(500) DEFAULT 'openid email profile'::character varying NOT NULL,
    provisioning_mode character varying(50) DEFAULT 'login_existing_only'::character varying NOT NULL,
    allowed_domains text,
    enabled boolean DEFAULT true NOT NULL,
    require_email_verified boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    allow_insecure boolean DEFAULT false NOT NULL,
    admin_group_claim text,
    admin_group_value text,
    rp_initiated_logout boolean DEFAULT false NOT NULL,
    login_match_claim character varying(64) DEFAULT 'email'::character varying NOT NULL
);


--
-- Name: passkeys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.passkeys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    credential_id text NOT NULL,
    public_key bytea NOT NULL,
    counter bigint DEFAULT 0 NOT NULL,
    transports jsonb DEFAULT '[]'::jsonb NOT NULL,
    device_type text,
    backed_up boolean DEFAULT false NOT NULL,
    aaguid text,
    name character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone
);


--
-- Name: password_reset_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_reset_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash character varying(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: pgp_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pgp_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid,
    fingerprint text NOT NULL,
    emails jsonb DEFAULT '[]'::jsonb NOT NULL,
    user_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    algorithm integer,
    armored_public text NOT NULL,
    armored_private text NOT NULL,
    key_created_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    protection text DEFAULT 'passphrase'::text NOT NULL,
    auto_email text,
    stale_at timestamp with time zone,
    CONSTRAINT pgp_keys_protection_check CHECK ((protection = ANY (ARRAY['passphrase'::text, 'login'::text])))
);


--
-- Name: pgp_public_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pgp_public_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    email text NOT NULL,
    fingerprint text NOT NULL,
    armored text NOT NULL,
    source text NOT NULL,
    verified boolean DEFAULT false NOT NULL,
    first_seen timestamp with time zone DEFAULT now() NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    auto_collected boolean DEFAULT false NOT NULL,
    CONSTRAINT pgp_public_keys_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'wkd'::text, 'autocrypt'::text, 'attachment'::text])))
);


--
-- Name: push_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_subscriptions (
    id integer NOT NULL,
    user_id uuid NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: push_subscriptions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.push_subscriptions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: push_subscriptions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.push_subscriptions_id_seq OWNED BY public.push_subscriptions.id;


--
-- Name: scheduled_message_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scheduled_message_attachments (
    scheduled_id uuid NOT NULL,
    attachment_index smallint NOT NULL,
    chunk_index integer NOT NULL,
    meta_enc bytea,
    data_enc bytea NOT NULL,
    CONSTRAINT scheduled_message_attachments_attachment_index_check CHECK ((attachment_index >= 0)),
    CONSTRAINT scheduled_message_attachments_check CHECK (((meta_enc IS NULL) OR (chunk_index = 0))),
    CONSTRAINT scheduled_message_attachments_chunk_index_check CHECK ((chunk_index >= 0)),
    CONSTRAINT scheduled_message_attachments_data_enc_check CHECK ((octet_length(data_enc) <= (1048576 + 29)))
);


--
-- Name: scheduled_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scheduled_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    client_key uuid NOT NULL,
    status text DEFAULT 'scheduled'::text NOT NULL,
    send_at timestamp with time zone NOT NULL,
    due_at timestamp with time zone NOT NULL,
    time_zone character varying(64),
    version integer DEFAULT 1 NOT NULL,
    summary_enc bytea,
    payload_enc bytea,
    payload_bytes integer DEFAULT 0 NOT NULL,
    attachment_bytes bigint DEFAULT 0 NOT NULL,
    attempts smallint DEFAULT 0 NOT NULL,
    claim_token uuid,
    claimed_at timestamp with time zone,
    smtp_started_at timestamp with time zone,
    smtp_accepted_at timestamp with time zone,
    edit_token uuid,
    edit_lease_until timestamp with time zone,
    pause_reason text,
    status_before text,
    failure_code character varying(64),
    result_enc bytea,
    sent_at timestamp with time zone,
    sent_late boolean DEFAULT false NOT NULL,
    purge_after timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT scheduled_messages_attachment_bytes_check CHECK (((attachment_bytes >= 0) AND (attachment_bytes <= 26214400))),
    CONSTRAINT scheduled_messages_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT scheduled_messages_check CHECK (((smtp_accepted_at IS NULL) OR (smtp_started_at IS NOT NULL))),
    CONSTRAINT scheduled_messages_pause_reason_check CHECK ((pause_reason = ANY (ARRAY['overdue'::text, 'restored'::text, 'edit_abandoned'::text, 'account_disabled'::text, 'needs_reauth'::text, 'user'::text]))),
    CONSTRAINT scheduled_messages_payload_bytes_check CHECK ((payload_bytes >= 0)),
    CONSTRAINT scheduled_messages_payload_enc_check CHECK ((octet_length(payload_enc) <= (10485760 + 29))),
    CONSTRAINT scheduled_messages_status_before_check CHECK ((status_before = ANY (ARRAY['scheduled'::text, 'paused'::text, 'failed'::text, 'uncertain'::text]))),
    CONSTRAINT scheduled_messages_status_check CHECK ((status = ANY (ARRAY['scheduled'::text, 'editing'::text, 'sending'::text, 'sent'::text, 'failed'::text, 'paused'::text, 'uncertain'::text, 'cancelled'::text]))),
    CONSTRAINT scheduled_messages_version_check CHECK ((version >= 1))
);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version character varying(255) NOT NULL,
    applied_at timestamp with time zone DEFAULT now()
);


--
-- Name: secure_message_replies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.secure_message_replies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    secure_message_id uuid NOT NULL,
    ciphertext bytea NOT NULL,
    iv text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    read_at timestamp with time zone
);


--
-- Name: secure_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.secure_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    token text NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid,
    sender_name text,
    sender_email text NOT NULL,
    recipients jsonb DEFAULT '[]'::jsonb NOT NULL,
    ciphertext bytea NOT NULL,
    iv text NOT NULL,
    salt text NOT NULL,
    iterations integer NOT NULL,
    auth_verifier text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    first_opened_at timestamp with time zone,
    last_opened_at timestamp with time zone,
    open_count integer DEFAULT 0 NOT NULL,
    failed_attempts integer DEFAULT 0 NOT NULL,
    locked_at timestamp with time zone
);


--
-- Name: signature_images; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signature_images (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    content_type text NOT NULL,
    data bytea NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: signatures; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signatures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    html text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: snoozed_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.snoozed_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    message_id_header text NOT NULL,
    original_folder character varying(500) NOT NULL,
    snooze_until timestamp with time zone NOT NULL,
    snoozed_folder character varying(500) DEFAULT 'Snoozed'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: system_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.system_settings (
    key character varying(100) NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: trusted_devices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trusted_devices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash character varying(64) NOT NULL,
    device_label character varying(255),
    created_at timestamp with time zone DEFAULT now(),
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone DEFAULT now()
);


--
-- Name: unfetchable_uids; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unfetchable_uids (
    account_id uuid NOT NULL,
    folder character varying(500) NOT NULL,
    uid bigint NOT NULL,
    uid_validity bigint,
    attempts integer DEFAULT 1 NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_attempt_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_identities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    issuer character varying(500) NOT NULL,
    subject character varying(500) NOT NULL,
    email character varying(255),
    email_verified boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    last_used_at timestamp with time zone
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    username character varying(255) NOT NULL,
    password_hash character varying(255),
    created_at timestamp with time zone DEFAULT now(),
    preferences jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_admin boolean DEFAULT false NOT NULL,
    totp_secret text,
    totp_enabled boolean DEFAULT false NOT NULL,
    display_name character varying(100),
    avatar text,
    recovery_email character varying(255),
    lock_pin_hash text,
    last_seen_at timestamp with time zone,
    ai_enabled boolean DEFAULT true NOT NULL,
    ai_writing_style text,
    ai_writing_style_enabled boolean DEFAULT false NOT NULL,
    ai_writing_style_samples integer,
    ai_writing_style_updated_at timestamp with time zone,
    pgp_kdf_salt text
);


--
-- Name: auth_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_events ALTER COLUMN id SET DEFAULT nextval('public.auth_events_id_seq'::regclass);


--
-- Name: push_subscriptions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions ALTER COLUMN id SET DEFAULT nextval('public.push_subscriptions_id_seq'::regclass);


--
-- Name: account_aliases account_aliases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_aliases
    ADD CONSTRAINT account_aliases_pkey PRIMARY KEY (id);


--
-- Name: address_books address_books_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.address_books
    ADD CONSTRAINT address_books_pkey PRIMARY KEY (id);


--
-- Name: address_books address_books_user_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.address_books
    ADD CONSTRAINT address_books_user_id_name_key UNIQUE (user_id, name);


--
-- Name: ai_codex_credentials ai_codex_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_codex_credentials
    ADD CONSTRAINT ai_codex_credentials_pkey PRIMARY KEY (singleton);


--
-- Name: ai_codex_device_flows ai_codex_device_flows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_codex_device_flows
    ADD CONSTRAINT ai_codex_device_flows_pkey PRIMARY KEY (id);


--
-- Name: api_tokens api_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_pkey PRIMARY KEY (id);


--
-- Name: auth_events auth_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_events
    ADD CONSTRAINT auth_events_pkey PRIMARY KEY (id);


--
-- Name: block_list block_list_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.block_list
    ADD CONSTRAINT block_list_pkey PRIMARY KEY (id);


--
-- Name: block_list block_list_user_id_email_address_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.block_list
    ADD CONSTRAINT block_list_user_id_email_address_key UNIQUE (user_id, email_address);


--
-- Name: caldav_accounts caldav_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.caldav_accounts
    ADD CONSTRAINT caldav_accounts_pkey PRIMARY KEY (id);


--
-- Name: caldav_accounts caldav_accounts_user_id_server_url_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.caldav_accounts
    ADD CONSTRAINT caldav_accounts_user_id_server_url_username_key UNIQUE (user_id, server_url, username);


--
-- Name: calendar_events calendar_events_calendar_id_href_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_calendar_id_href_key UNIQUE (calendar_id, href);


--
-- Name: calendar_events calendar_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_pkey PRIMARY KEY (id);


--
-- Name: calendar_invite_replies calendar_invite_replies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_invite_replies
    ADD CONSTRAINT calendar_invite_replies_pkey PRIMARY KEY (user_id, uid, recurrence_id);


--
-- Name: calendars calendars_account_id_url_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendars
    ADD CONSTRAINT calendars_account_id_url_key UNIQUE (account_id, url);


--
-- Name: calendars calendars_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendars
    ADD CONSTRAINT calendars_pkey PRIMARY KEY (id);


--
-- Name: category_list_sources category_list_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_list_sources
    ADD CONSTRAINT category_list_sources_pkey PRIMARY KEY (id);


--
-- Name: category_list_sources category_list_sources_user_id_source_type_value_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_list_sources
    ADD CONSTRAINT category_list_sources_user_id_source_type_value_key UNIQUE (user_id, source_type, value);


--
-- Name: contact_group_members contact_group_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_group_members
    ADD CONSTRAINT contact_group_members_pkey PRIMARY KEY (group_id, contact_id);


--
-- Name: contact_groups contact_groups_address_book_id_uid_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_groups
    ADD CONSTRAINT contact_groups_address_book_id_uid_key UNIQUE (address_book_id, uid);


--
-- Name: contact_groups contact_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_groups
    ADD CONSTRAINT contact_groups_pkey PRIMARY KEY (id);


--
-- Name: contacts contacts_address_book_id_uid_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_address_book_id_uid_key UNIQUE (address_book_id, uid);


--
-- Name: contacts contacts_pkey1; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_pkey1 PRIMARY KEY (id);


--
-- Name: email_accounts email_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_accounts
    ADD CONSTRAINT email_accounts_pkey PRIMARY KEY (id);


--
-- Name: email_otp_tokens email_otp_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_otp_tokens
    ADD CONSTRAINT email_otp_tokens_pkey PRIMARY KEY (id);


--
-- Name: folders folders_account_id_path_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_account_id_path_key UNIQUE (account_id, path);


--
-- Name: folders folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_pkey PRIMARY KEY (id);


--
-- Name: inbox_rule_forwards inbox_rule_forwards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_rule_forwards
    ADD CONSTRAINT inbox_rule_forwards_pkey PRIMARY KEY (id);


--
-- Name: inbox_rule_forwards inbox_rule_forwards_rule_id_message_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_rule_forwards
    ADD CONSTRAINT inbox_rule_forwards_rule_id_message_id_key UNIQUE (rule_id, message_id);


--
-- Name: inbox_rules inbox_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_rules
    ADD CONSTRAINT inbox_rules_pkey PRIMARY KEY (id);


--
-- Name: integration_config integration_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_config
    ADD CONSTRAINT integration_config_pkey PRIMARY KEY (id);


--
-- Name: invites invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_pkey PRIMARY KEY (id);


--
-- Name: invites invites_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_token_key UNIQUE (token);


--
-- Name: mail_invites mail_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mail_invites
    ADD CONSTRAINT mail_invites_pkey PRIMARY KEY (message_id);


--
-- Name: messages messages_account_id_uid_folder_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_account_id_uid_folder_key UNIQUE (account_id, uid, folder);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: oidc_providers oidc_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_providers
    ADD CONSTRAINT oidc_providers_pkey PRIMARY KEY (id);


--
-- Name: oidc_providers oidc_providers_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_providers
    ADD CONSTRAINT oidc_providers_slug_key UNIQUE (slug);


--
-- Name: passkeys passkeys_credential_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkeys
    ADD CONSTRAINT passkeys_credential_id_key UNIQUE (credential_id);


--
-- Name: passkeys passkeys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkeys
    ADD CONSTRAINT passkeys_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_token_hash_key UNIQUE (token_hash);


--
-- Name: pgp_keys pgp_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pgp_keys
    ADD CONSTRAINT pgp_keys_pkey PRIMARY KEY (id);


--
-- Name: pgp_keys pgp_keys_user_id_fingerprint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pgp_keys
    ADD CONSTRAINT pgp_keys_user_id_fingerprint_key UNIQUE (user_id, fingerprint);


--
-- Name: pgp_public_keys pgp_public_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pgp_public_keys
    ADD CONSTRAINT pgp_public_keys_pkey PRIMARY KEY (id);


--
-- Name: pgp_public_keys pgp_public_keys_user_id_email_fingerprint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pgp_public_keys
    ADD CONSTRAINT pgp_public_keys_user_id_email_fingerprint_key UNIQUE (user_id, email, fingerprint);


--
-- Name: push_subscriptions push_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: push_subscriptions push_subscriptions_user_id_endpoint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_user_id_endpoint_key UNIQUE (user_id, endpoint);


--
-- Name: scheduled_message_attachments scheduled_message_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_message_attachments
    ADD CONSTRAINT scheduled_message_attachments_pkey PRIMARY KEY (scheduled_id, attachment_index, chunk_index);


--
-- Name: scheduled_messages scheduled_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_messages
    ADD CONSTRAINT scheduled_messages_pkey PRIMARY KEY (id);


--
-- Name: scheduled_messages scheduled_messages_user_id_client_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_messages
    ADD CONSTRAINT scheduled_messages_user_id_client_key_key UNIQUE (user_id, client_key);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: secure_message_replies secure_message_replies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_message_replies
    ADD CONSTRAINT secure_message_replies_pkey PRIMARY KEY (id);


--
-- Name: secure_messages secure_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_messages
    ADD CONSTRAINT secure_messages_pkey PRIMARY KEY (id);


--
-- Name: secure_messages secure_messages_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_messages
    ADD CONSTRAINT secure_messages_token_key UNIQUE (token);


--
-- Name: signature_images signature_images_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signature_images
    ADD CONSTRAINT signature_images_pkey PRIMARY KEY (id);


--
-- Name: signatures signatures_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signatures
    ADD CONSTRAINT signatures_pkey PRIMARY KEY (id);


--
-- Name: snoozed_messages snoozed_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snoozed_messages
    ADD CONSTRAINT snoozed_messages_pkey PRIMARY KEY (id);


--
-- Name: system_settings system_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_settings
    ADD CONSTRAINT system_settings_pkey PRIMARY KEY (key);


--
-- Name: trusted_devices trusted_devices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trusted_devices
    ADD CONSTRAINT trusted_devices_pkey PRIMARY KEY (id);


--
-- Name: unfetchable_uids unfetchable_uids_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unfetchable_uids
    ADD CONSTRAINT unfetchable_uids_pkey PRIMARY KEY (account_id, folder, uid);


--
-- Name: user_identities user_identities_issuer_subject_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_identities
    ADD CONSTRAINT user_identities_issuer_subject_key UNIQUE (issuer, subject);


--
-- Name: user_identities user_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_identities
    ADD CONSTRAINT user_identities_pkey PRIMARY KEY (id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: users users_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);


--
-- Name: account_aliases_signature_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_aliases_signature_id_idx ON public.account_aliases USING btree (signature_id);


--
-- Name: contact_group_members_contact_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contact_group_members_contact_idx ON public.contact_group_members USING btree (contact_id);


--
-- Name: contact_groups_user_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX contact_groups_user_name_idx ON public.contact_groups USING btree (user_id, lower(name));


--
-- Name: contacts_book_primary_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX contacts_book_primary_email_idx ON public.contacts USING btree (address_book_id, primary_email) WHERE (primary_email IS NOT NULL);


--
-- Name: contacts_display_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contacts_display_name_idx ON public.contacts USING btree (user_id, lower(display_name));


--
-- Name: contacts_display_name_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contacts_display_name_trgm ON public.contacts USING gin (display_name public.gin_trgm_ops);


--
-- Name: contacts_organization_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contacts_organization_trgm ON public.contacts USING gin (organization public.gin_trgm_ops);


--
-- Name: contacts_primary_email_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contacts_primary_email_trgm ON public.contacts USING gin (primary_email public.gin_trgm_ops);


--
-- Name: contacts_user_primary_email_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contacts_user_primary_email_lookup_idx ON public.contacts USING btree (user_id, primary_email) WHERE (primary_email IS NOT NULL);


--
-- Name: email_accounts_signature_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_accounts_signature_id_idx ON public.email_accounts USING btree (signature_id);


--
-- Name: idx_ai_codex_flows_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_codex_flows_expiry ON public.ai_codex_device_flows USING btree (expires_at) WHERE (state = ANY (ARRAY['pending'::text, 'polling'::text, 'authorized'::text]));


--
-- Name: idx_ai_codex_flows_owner_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_codex_flows_owner_state ON public.ai_codex_device_flows USING btree (admin_user_id, session_hash, state);


--
-- Name: idx_api_tokens_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_api_tokens_token_hash ON public.api_tokens USING btree (token_hash);


--
-- Name: idx_api_tokens_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_tokens_user_id ON public.api_tokens USING btree (user_id);


--
-- Name: idx_auth_events_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_auth_events_created_at ON public.auth_events USING btree (created_at DESC);


--
-- Name: idx_block_list_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_block_list_user ON public.block_list USING btree (user_id);


--
-- Name: idx_caldav_accounts_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_caldav_accounts_user ON public.caldav_accounts USING btree (user_id);


--
-- Name: idx_calendar_events_user_range; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_calendar_events_user_range ON public.calendar_events USING btree (user_id, range_start, range_end);


--
-- Name: idx_calendars_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_calendars_user ON public.calendars USING btree (user_id);


--
-- Name: idx_email_otp_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_otp_user_id ON public.email_otp_tokens USING btree (user_id);


--
-- Name: idx_inbox_rule_forwards_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbox_rule_forwards_status ON public.inbox_rule_forwards USING btree (status, created_at);


--
-- Name: idx_inbox_rules_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbox_rules_account ON public.inbox_rules USING btree (account_id) WHERE (account_id IS NOT NULL);


--
-- Name: idx_inbox_rules_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbox_rules_user ON public.inbox_rules USING btree (user_id, enabled, priority);


--
-- Name: idx_mail_invites_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mail_invites_account ON public.mail_invites USING btree (account_id);


--
-- Name: idx_messages_account_folder; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_account_folder ON public.messages USING btree (account_id, folder);


--
-- Name: idx_messages_account_message_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_account_message_id ON public.messages USING btree (account_id, message_id) WHERE (message_id IS NOT NULL);


--
-- Name: idx_messages_account_thread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_account_thread ON public.messages USING btree (account_id, thread_id);


--
-- Name: idx_messages_body; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_body ON public.messages USING gin (to_tsvector('english'::regconfig, COALESCE(body_text, ''::text)));


--
-- Name: idx_messages_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_category ON public.messages USING btree (account_id, folder, category, date DESC) WHERE (is_deleted = false);


--
-- Name: idx_messages_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_date ON public.messages USING btree (date DESC);


--
-- Name: idx_messages_from_email_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_from_email_trgm ON public.messages USING gin (from_email public.gin_trgm_ops);


--
-- Name: idx_messages_from_name_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_from_name_trgm ON public.messages USING gin (from_name public.gin_trgm_ops);


--
-- Name: idx_messages_list; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_list ON public.messages USING btree (account_id, folder, date DESC) WHERE (is_deleted = false);


--
-- Name: idx_messages_list_unread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_list_unread ON public.messages USING btree (account_id, folder, date DESC) WHERE ((is_deleted = false) AND (is_read = false));


--
-- Name: idx_messages_msg_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_msg_id ON public.messages USING btree (message_id) WHERE (message_id IS NOT NULL);


--
-- Name: idx_messages_norm_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_norm_subject ON public.messages USING btree (account_id, normalized_subject) WHERE ((is_deleted = false) AND (normalized_subject IS NOT NULL));


--
-- Name: idx_messages_reaction_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_reaction_target ON public.messages USING btree (account_id, in_reply_to) WHERE (reaction_parts IS NOT NULL);


--
-- Name: idx_messages_read; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_read ON public.messages USING btree (is_read);


--
-- Name: idx_messages_search_vector; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_search_vector ON public.messages USING gin (search_vector);


--
-- Name: idx_messages_subject_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_subject_trgm ON public.messages USING gin (subject public.gin_trgm_ops);


--
-- Name: idx_messages_thread_count; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_thread_count ON public.messages USING btree (account_id, thread_key, message_id) WHERE ((is_deleted = false) AND (message_id IS NOT NULL));


--
-- Name: idx_messages_thread_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_thread_key ON public.messages USING btree (account_id, folder, thread_key, date DESC) WHERE (is_deleted = false);


--
-- Name: idx_messages_thread_key_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_thread_key_lookup ON public.messages USING btree (account_id, thread_key) WHERE (is_deleted = false);


--
-- Name: idx_messages_threaded_dedup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_threaded_dedup ON public.messages USING btree (account_id, folder, thread_key, message_id, date) WHERE (is_deleted = false);


--
-- Name: users_recovery_email_lower_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_recovery_email_lower_key ON public.users USING btree (lower((recovery_email)::text)) WHERE (recovery_email IS NOT NULL);


--
-- Name: idx_prt_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_prt_token_hash ON public.password_reset_tokens USING btree (token_hash);


--
-- Name: idx_prt_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_prt_user_id ON public.password_reset_tokens USING btree (user_id);


--
-- Name: idx_push_subscriptions_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_push_subscriptions_user_id ON public.push_subscriptions USING btree (user_id);


--
-- Name: idx_scheduled_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scheduled_account ON public.scheduled_messages USING btree (account_id);


--
-- Name: idx_scheduled_account_sending; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_scheduled_account_sending ON public.scheduled_messages USING btree (account_id) WHERE (status = 'sending'::text);


--
-- Name: idx_scheduled_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scheduled_due ON public.scheduled_messages USING btree (due_at) WHERE (status = 'scheduled'::text);


--
-- Name: idx_scheduled_editing; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scheduled_editing ON public.scheduled_messages USING btree (edit_lease_until) WHERE (status = 'editing'::text);


--
-- Name: idx_scheduled_purge; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scheduled_purge ON public.scheduled_messages USING btree (purge_after) WHERE (purge_after IS NOT NULL);


--
-- Name: idx_scheduled_sending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scheduled_sending ON public.scheduled_messages USING btree (claimed_at) WHERE (status = 'sending'::text);


--
-- Name: idx_scheduled_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scheduled_user ON public.scheduled_messages USING btree (user_id, status, send_at);


--
-- Name: idx_snoozed_messages_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_snoozed_messages_account ON public.snoozed_messages USING btree (account_id);


--
-- Name: idx_snoozed_messages_until; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_snoozed_messages_until ON public.snoozed_messages USING btree (snooze_until);


--
-- Name: idx_trusted_devices_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_trusted_devices_token_hash ON public.trusted_devices USING btree (token_hash);


--
-- Name: idx_trusted_devices_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trusted_devices_user_id ON public.trusted_devices USING btree (user_id);


--
-- Name: idx_unfetchable_uids_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_unfetchable_uids_lookup ON public.unfetchable_uids USING btree (account_id, folder);


--
-- Name: integration_config_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX integration_config_provider_idx ON public.integration_config USING btree (provider);


--
-- Name: passkeys_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX passkeys_user_id_idx ON public.passkeys USING btree (user_id);


--
-- Name: pgp_keys_auto_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX pgp_keys_auto_email_idx ON public.pgp_keys USING btree (user_id, auto_email) WHERE (auto_email IS NOT NULL);


--
-- Name: pgp_keys_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pgp_keys_user_id_idx ON public.pgp_keys USING btree (user_id);


--
-- Name: pgp_public_keys_user_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pgp_public_keys_user_email_idx ON public.pgp_public_keys USING btree (user_id, email);


--
-- Name: secure_message_replies_message_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX secure_message_replies_message_idx ON public.secure_message_replies USING btree (secure_message_id);


--
-- Name: secure_messages_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX secure_messages_expires_at_idx ON public.secure_messages USING btree (expires_at);


--
-- Name: secure_messages_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX secure_messages_user_id_idx ON public.secure_messages USING btree (user_id);


--
-- Name: signature_images_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signature_images_user_id_idx ON public.signature_images USING btree (user_id);


--
-- Name: signatures_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signatures_user_id_idx ON public.signatures USING btree (user_id);


--
-- Name: account_aliases account_aliases_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_aliases
    ADD CONSTRAINT account_aliases_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: account_aliases account_aliases_signature_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_aliases
    ADD CONSTRAINT account_aliases_signature_id_fkey FOREIGN KEY (signature_id) REFERENCES public.signatures(id) ON DELETE SET NULL;


--
-- Name: address_books address_books_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.address_books
    ADD CONSTRAINT address_books_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: ai_codex_device_flows ai_codex_device_flows_admin_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_codex_device_flows
    ADD CONSTRAINT ai_codex_device_flows_admin_user_id_fkey FOREIGN KEY (admin_user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: api_tokens api_tokens_oidc_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_oidc_provider_id_fkey FOREIGN KEY (oidc_provider_id) REFERENCES public.oidc_providers(id) ON DELETE CASCADE;


--
-- Name: api_tokens api_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: auth_events auth_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_events
    ADD CONSTRAINT auth_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: block_list block_list_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.block_list
    ADD CONSTRAINT block_list_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: caldav_accounts caldav_accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.caldav_accounts
    ADD CONSTRAINT caldav_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: calendar_events calendar_events_calendar_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_calendar_id_fkey FOREIGN KEY (calendar_id) REFERENCES public.calendars(id) ON DELETE CASCADE;


--
-- Name: calendar_events calendar_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: calendar_invite_replies calendar_invite_replies_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_invite_replies
    ADD CONSTRAINT calendar_invite_replies_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: calendars calendars_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendars
    ADD CONSTRAINT calendars_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.caldav_accounts(id) ON DELETE CASCADE;


--
-- Name: calendars calendars_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendars
    ADD CONSTRAINT calendars_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: category_list_sources category_list_sources_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_list_sources
    ADD CONSTRAINT category_list_sources_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: contact_group_members contact_group_members_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_group_members
    ADD CONSTRAINT contact_group_members_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: contact_group_members contact_group_members_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_group_members
    ADD CONSTRAINT contact_group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.contact_groups(id) ON DELETE CASCADE;


--
-- Name: contact_groups contact_groups_address_book_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_groups
    ADD CONSTRAINT contact_groups_address_book_id_fkey FOREIGN KEY (address_book_id) REFERENCES public.address_books(id) ON DELETE CASCADE;


--
-- Name: contact_groups contact_groups_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_groups
    ADD CONSTRAINT contact_groups_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: contacts contacts_address_book_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_address_book_id_fkey FOREIGN KEY (address_book_id) REFERENCES public.address_books(id) ON DELETE CASCADE;


--
-- Name: contacts contacts_user_id_fkey1; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_user_id_fkey1 FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: email_accounts email_accounts_signature_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_accounts
    ADD CONSTRAINT email_accounts_signature_id_fkey FOREIGN KEY (signature_id) REFERENCES public.signatures(id) ON DELETE SET NULL;


--
-- Name: email_accounts email_accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_accounts
    ADD CONSTRAINT email_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: email_otp_tokens email_otp_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_otp_tokens
    ADD CONSTRAINT email_otp_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: folders folders_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: inbox_rule_forwards inbox_rule_forwards_rule_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_rule_forwards
    ADD CONSTRAINT inbox_rule_forwards_rule_id_fkey FOREIGN KEY (rule_id) REFERENCES public.inbox_rules(id) ON DELETE CASCADE;


--
-- Name: inbox_rules inbox_rules_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_rules
    ADD CONSTRAINT inbox_rules_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: inbox_rules inbox_rules_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_rules
    ADD CONSTRAINT inbox_rules_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: integration_config integration_config_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_config
    ADD CONSTRAINT integration_config_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: invites invites_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: invites invites_used_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_used_by_fkey FOREIGN KEY (used_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: mail_invites mail_invites_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mail_invites
    ADD CONSTRAINT mail_invites_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: mail_invites mail_invites_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mail_invites
    ADD CONSTRAINT mail_invites_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.messages(id) ON DELETE CASCADE;


--
-- Name: messages messages_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: passkeys passkeys_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkeys
    ADD CONSTRAINT passkeys_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: password_reset_tokens password_reset_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: pgp_keys pgp_keys_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pgp_keys
    ADD CONSTRAINT pgp_keys_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE SET NULL;


--
-- Name: pgp_keys pgp_keys_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pgp_keys
    ADD CONSTRAINT pgp_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: pgp_public_keys pgp_public_keys_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pgp_public_keys
    ADD CONSTRAINT pgp_public_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: push_subscriptions push_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: scheduled_message_attachments scheduled_message_attachments_scheduled_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_message_attachments
    ADD CONSTRAINT scheduled_message_attachments_scheduled_id_fkey FOREIGN KEY (scheduled_id) REFERENCES public.scheduled_messages(id) ON DELETE CASCADE;


--
-- Name: scheduled_messages scheduled_messages_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_messages
    ADD CONSTRAINT scheduled_messages_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: scheduled_messages scheduled_messages_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_messages
    ADD CONSTRAINT scheduled_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: secure_message_replies secure_message_replies_secure_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_message_replies
    ADD CONSTRAINT secure_message_replies_secure_message_id_fkey FOREIGN KEY (secure_message_id) REFERENCES public.secure_messages(id) ON DELETE CASCADE;


--
-- Name: secure_messages secure_messages_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_messages
    ADD CONSTRAINT secure_messages_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE SET NULL;


--
-- Name: secure_messages secure_messages_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_messages
    ADD CONSTRAINT secure_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: signature_images signature_images_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signature_images
    ADD CONSTRAINT signature_images_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: signatures signatures_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signatures
    ADD CONSTRAINT signatures_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: snoozed_messages snoozed_messages_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snoozed_messages
    ADD CONSTRAINT snoozed_messages_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: snoozed_messages snoozed_messages_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snoozed_messages
    ADD CONSTRAINT snoozed_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: trusted_devices trusted_devices_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trusted_devices
    ADD CONSTRAINT trusted_devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: unfetchable_uids unfetchable_uids_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unfetchable_uids
    ADD CONSTRAINT unfetchable_uids_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: user_identities user_identities_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_identities
    ADD CONSTRAINT user_identities_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.oidc_providers(id) ON DELETE CASCADE;


--
-- Name: user_identities user_identities_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_identities
    ADD CONSTRAINT user_identities_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict gytoWNSI4GKujcAkGKhO9Xnz1Dt8Mbp0D014NMJE3OmMF8PIELSjIOYhtxDfH3S

