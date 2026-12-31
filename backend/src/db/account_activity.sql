-- Run in the pgAdmin Query Tool for the webhook_login database.
SELECT id, name, email, created_at, last_login_at, login_count
FROM public.relay_users
ORDER BY COALESCE(last_login_at, created_at) DESC;
