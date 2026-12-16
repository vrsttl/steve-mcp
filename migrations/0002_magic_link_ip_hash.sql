-- Sign-in link limits per (email, client IP): ip_hash is an HMAC-SHA-256 of
-- CF-Connecting-IP under a key derived from MASTER_KEY. Raw IPs are never stored.
ALTER TABLE magic_link_tokens ADD COLUMN ip_hash TEXT NOT NULL DEFAULT '';
CREATE INDEX magic_link_tokens_email_ip ON magic_link_tokens (email, ip_hash, created_at);
