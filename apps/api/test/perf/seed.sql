-- Realistic mail volume for the read-query benchmark (apps/api/test/perf/README.md).
-- One user, 3 accounts, about 50 000 messages: a 20 000 message Archive, big INBOXes, Sent, Drafts, Trash.
-- Roughly 70 % of messages sit in threads of 4 consecutive messages (threads cross folders), 35 % are unread,
-- 4 % starred, 10 % have attachments, 5 % deleted, snoozed rows, bodies of a few KB, snippets everywhere.
-- Deterministic apart from now(): re-running on an empty database gives the same shape.
-- Runs through `pool.query(text)` as one multi-statement script (no parameters, no psql meta-commands).

INSERT INTO users (id, username) VALUES ('00000000-0000-4000-8000-000000000001', 'perf');

INSERT INTO email_accounts (id, user_id, name, email_address, sort_order) VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000001', 'Work', 'work@example.org', 1),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-000000000001', 'Home', 'home@example.org', 2),
  ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-000000000001', 'Side', 'side@example.org', 3);

INSERT INTO folders (account_id, path, name, delimiter, special_use)
SELECT a.id, f.path, f.path, '/', f.su
FROM email_accounts a,
     (VALUES ('INBOX', NULL), ('Sent', '\Sent'), ('Drafts', '\Drafts'), ('Trash', '\Trash'),
             ('Archive', '\Archive'), ('Projects/2024', NULL)) AS f(path, su);

-- messages: per account a series, folder chosen by a fixed distribution (account 1 owns the big Archive)
INSERT INTO messages (account_id, uid, folder, message_id, subject, from_name, from_email, to_addresses,
                      date, snippet, body_text, is_read, is_starred, is_deleted, has_attachments, flags,
                      thread_id, in_reply_to, is_bulk, list_unsubscribe)
SELECT a.id,
       g.n,
       f.folder,
       '<' || a.n || '.' || g.n || '@mail.example.net>',
       CASE WHEN g.n % 4 = 0 THEN 'Re: ' ELSE '' END || (ARRAY['Invoice','Meeting notes','Project update','Weekend plans',
         'Your order has shipped','Quarterly report','Security alert','Photos from the trip','Lunch?','Contract draft'])[1 + g.n/4 % 10]
         || ' #' || (g.n/4),
       'Sender ' || (g.n * 7 % 997),
       'sender' || (g.n * 7 % 997) || '@' || (ARRAY['example.com','corp.example.org','news.example.net'])[1 + g.n % 3],
       ('[{"name":"Me","email":"' || a.addr || '"}]')::jsonb,
       now() - ((g.n / 2) * interval '9 minutes') - (g.n % 2) * interval '0 seconds',
       'Snippet of message ' || g.n || ' about ' || (ARRAY['budget','roadmap','holiday','deploy','invoice'])[1 + g.n % 5],
       repeat('Body line ' || g.n || ' lorem ipsum dolor sit amet ' || (ARRAY['budget','roadmap','holiday','deploy','invoice'])[1 + g.n % 5] || E'.\n', 40),
       (g.n % 100) >= 35,
       g.n % 25 = 0,
       g.n % 20 = 7,
       g.n % 10 = 3,
       CASE WHEN f.folder = 'Drafts' THEN '["\\Draft"]'::jsonb ELSE '[]'::jsonb END,
       CASE WHEN g.n % 10 < 7 THEN 'th-' || a.n || '-' || (g.n / 4) END,
       CASE WHEN g.n % 4 <> 0 AND g.n % 10 < 7 THEN '<' || a.n || '.' || (g.n - 1) || '@mail.example.net>' END,
       g.n % 9 = 0,
       CASE WHEN g.n % 9 = 0 THEN '<mailto:unsub@example.net>' END
FROM (VALUES (1, '00000000-0000-4000-8000-0000000000a1'::uuid, 'work@example.org', 25000),
             (2, '00000000-0000-4000-8000-0000000000a2'::uuid, 'home@example.org', 13000),
             (3, '00000000-0000-4000-8000-0000000000a3'::uuid, 'side@example.org', 12000)) AS a(n, id, addr, total)
CROSS JOIN LATERAL generate_series(1, a.total) AS g(n)
CROSS JOIN LATERAL (SELECT CASE
    WHEN a.n = 1 AND g.n % 5 < 4 AND g.n <= 20000 * 5 / 4 THEN 'Archive'     -- 20 000 rows
    WHEN g.n % 50 = 1 THEN 'Sent'
    WHEN g.n % 500 = 2 THEN 'Drafts'
    WHEN g.n % 100 = 3 THEN 'Trash'
    WHEN g.n % 40 = 4 THEN 'Projects/2024'
    ELSE 'INBOX' END AS folder) f;

-- Snoozed: one live record per 300th INBOX-or-Archive message, moved to the Snoozed folder row itself for a third.
UPDATE messages SET folder = 'Snoozed' WHERE uid % 900 = 11 AND folder IN ('INBOX', 'Archive');
INSERT INTO snoozed_messages (user_id, account_id, message_id_header, original_folder, snooze_until, snoozed_folder)
SELECT '00000000-0000-4000-8000-000000000001', account_id, message_id, 'INBOX',
       now() + (uid % 1000) * interval '1 hour', 'Snoozed'
FROM messages WHERE folder = 'Snoozed';
-- Snoozed mail that stayed in its own folder (the "elsewhere" case).
INSERT INTO snoozed_messages (user_id, account_id, message_id_header, original_folder, snooze_until, snoozed_folder)
SELECT '00000000-0000-4000-8000-000000000001', account_id, message_id, folder,
       now() + (uid % 500) * interval '1 hour', folder
FROM messages WHERE uid % 1500 = 13 AND folder IN ('INBOX', 'Archive');

-- Folder counters as the engine keeps them.
INSERT INTO folders (account_id, path, name, delimiter) SELECT DISTINCT account_id, 'Snoozed', 'Snoozed', '/' FROM messages WHERE folder = 'Snoozed';
UPDATE folders f SET total_count = c.total, unread_count = c.unread,
       server_total_count = c.total, server_unread_count = c.unread, server_counts_at = now()
FROM (SELECT account_id, folder, count(*) AS total, count(*) FILTER (WHERE NOT is_read) AS unread
      FROM messages WHERE NOT is_deleted GROUP BY 1, 2) c
WHERE c.account_id = f.account_id AND c.folder = f.path;

-- Contacts with and without photo for the sender lookup.
INSERT INTO address_books (id, user_id) VALUES ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000001');
INSERT INTO contacts (address_book_id, user_id, uid, display_name, primary_email, photo_data, is_auto, send_count)
SELECT '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000001', 'c' || g.n, 'Contact ' || g.n,
       'sender' || g.n || '@example.com', CASE WHEN g.n % 5 = 0 THEN 'data:image/png;base64,AAAA' END, g.n % 3 = 0, g.n % 20
FROM generate_series(1, 600) g(n);

-- Bulk-loaded GIN indexes keep a pending list that makes the first searches slow until it is flushed;
-- a steady-state server has flushed it (autovacuum), so flush it here to measure the steady state.
SELECT gin_clean_pending_list(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
  JOIN pg_am am ON am.oid = (SELECT relam FROM pg_class WHERE oid = i.indexrelid)
  WHERE c.relname = 'messages' AND am.amname = 'gin';
ANALYZE;
