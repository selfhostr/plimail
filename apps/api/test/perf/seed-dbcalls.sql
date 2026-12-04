-- Volume for the database-call measurement (dbcalls.ts): 1 user, 10 accounts, 300 folders (30 each),
-- 50 000 messages, 3 000 contacts, 2 CalDAV accounts with 6 calendars and 3 000 events, notifications.
-- Plain SQL, runs as one multi-statement script.
INSERT INTO users (id, username) VALUES ('00000000-0000-4000-8000-000000000001', 'perf');

INSERT INTO email_accounts (id, user_id, name, email_address, sort_order)
SELECT ('00000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-000000000001', 'Account ' || n, 'acc' || n || '@example.org', n
FROM generate_series(1, 10) n;

INSERT INTO folders (account_id, path, name, delimiter, special_use)
SELECT a.id, f.path, f.path, '/', f.su
FROM email_accounts a,
     (SELECT 'INBOX' AS path, NULL AS su UNION ALL SELECT 'Sent', '\Sent' UNION ALL SELECT 'Drafts', '\Drafts'
      UNION ALL SELECT 'Trash', '\Trash' UNION ALL SELECT 'Archive', '\Archive' UNION ALL SELECT 'Junk', '\Junk'
      UNION ALL SELECT 'Projects/p' || g, NULL FROM generate_series(1, 24) g) AS f;

-- 5 000 messages per account; INBOX 60 %, Archive 25 %, the rest spread
INSERT INTO messages (account_id, uid, folder, message_id, subject, from_name, from_email, to_addresses,
                      date, snippet, body_text, is_read, is_starred, is_deleted, has_attachments, flags,
                      thread_id, in_reply_to, is_bulk, list_unsubscribe)
SELECT a.id, g.n,
       CASE WHEN g.n % 20 < 12 THEN 'INBOX' WHEN g.n % 20 < 17 THEN 'Archive' WHEN g.n % 20 = 17 THEN 'Sent'
            WHEN g.n % 20 = 18 THEN 'Projects/p' || (1 + g.n % 24) ELSE 'Trash' END,
       '<' || a.sort_order || '.' || g.n || '@mail.example.net>',
       CASE WHEN g.n % 4 = 0 THEN 'Re: ' ELSE '' END || (ARRAY['Invoice','Meeting notes','Project update','Weekend plans',
         'Your order has shipped','Quarterly report','Security alert','Photos','Lunch?','Contract draft'])[1 + g.n/4 % 10] || ' #' || (g.n/4),
       'Sender ' || (g.n * 7 % 997), 'sender' || (g.n * 7 % 997) || '@' || (ARRAY['example.com','corp.example.org','news.example.net'])[1 + g.n % 3],
       ('[{"name":"Me","email":"' || a.email_address || '"}]')::jsonb,
       now() - ((g.n / 2) * interval '9 minutes'),
       'Snippet of message ' || g.n || ' about ' || (ARRAY['budget','roadmap','holiday','deploy','invoice'])[1 + g.n % 5],
       repeat('Body line ' || g.n || ' lorem ipsum ' || (ARRAY['budget','roadmap','holiday','deploy','invoice'])[1 + g.n % 5] || E'.\n', 30),
       (g.n % 100) >= 35, g.n % 25 = 0, g.n % 20 = 7, g.n % 10 = 3, '[]'::jsonb,
       CASE WHEN g.n % 10 < 7 THEN 'th-' || a.sort_order || '-' || (g.n / 4) END,
       CASE WHEN g.n % 4 <> 0 AND g.n % 10 < 7 THEN '<' || a.sort_order || '.' || (g.n - 1) || '@mail.example.net>' END,
       g.n % 9 = 0, CASE WHEN g.n % 9 = 0 THEN '<mailto:unsub@example.net>' END
FROM email_accounts a CROSS JOIN LATERAL generate_series(1, 5000) AS g(n);

UPDATE folders f SET total_count = c.total, unread_count = c.unread,
       server_total_count = c.total, server_unread_count = c.unread, server_counts_at = now(),
       uid_validity = 1, status_synced_uid_validity = 1, status_synced_uid_next = 5001, status_synced_at = now()
FROM (SELECT account_id, folder, count(*) AS total, count(*) FILTER (WHERE NOT is_read) AS unread
      FROM messages WHERE NOT is_deleted GROUP BY 1, 2) c
WHERE c.account_id = f.account_id AND c.folder = f.path;

INSERT INTO address_books (id, user_id) VALUES ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000001');
INSERT INTO contacts (address_book_id, user_id, uid, display_name, primary_email, emails, photo_data, is_auto, send_count)
SELECT '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000001', 'c' || g.n, 'Contact ' || g.n,
       'sender' || g.n || '@example.com', ('[{"value":"sender' || g.n || '@example.com"}]')::jsonb,
       CASE WHEN g.n % 5 = 0 THEN 'data:image/png;base64,AAAA' END, g.n % 3 = 0, g.n % 20
FROM generate_series(1, 3000) g(n);

INSERT INTO caldav_accounts (id, user_id, name, server_url, username, password)
SELECT ('00000000-0000-4000-8000-0000000002' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-4000-8000-000000000001',
       'Cal ' || n, 'https://dav.example.org/' || n, 'u' || n, 'x' FROM generate_series(1, 2) n;
INSERT INTO calendars (id, account_id, user_id, url, name)
SELECT ('00000000-0000-4000-8000-0000000003' || lpad(n::text, 2, '0'))::uuid,
       ('00000000-0000-4000-8000-0000000002' || lpad((1 + n % 2)::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-000000000001', 'https://dav.example.org/c' || n, 'Calendar ' || n
FROM generate_series(1, 6) n;
INSERT INTO calendar_events (calendar_id, user_id, href, etag, uid, ical, range_start, range_end)
SELECT ('00000000-0000-4000-8000-0000000003' || lpad((1 + g.n % 6)::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-000000000001', 'https://dav.example.org/e' || g.n || '.ics', 'e' || g.n, 'ev' || g.n,
       E'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:ev' || g.n || E'\r\nSUMMARY:Event ' || g.n ||
       E'\r\nDTSTART:' || to_char(now() + (g.n % 120 - 60) * interval '1 day' + (g.n % 10) * interval '1 hour', 'YYYYMMDD"T"HH24MI00"Z"') ||
       E'\r\nDTEND:' || to_char(now() + (g.n % 120 - 60) * interval '1 day' + (g.n % 10 + 1) * interval '1 hour', 'YYYYMMDD"T"HH24MI00"Z"') ||
       E'\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
       now() + (g.n % 120 - 60) * interval '1 day' + (g.n % 10) * interval '1 hour',
       now() + (g.n % 120 - 60) * interval '1 day' + (g.n % 10 + 1) * interval '1 hour'
FROM generate_series(1, 3000) g(n);

INSERT INTO user_notifications (user_id, kind, title, detail, read)
SELECT '00000000-0000-4000-8000-000000000001', 'rule_failed', 'N' || n, 'd' || n, n % 3 = 0 FROM generate_series(1, 50) n;

ANALYZE;
