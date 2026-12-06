# NAHLA Firestore Security Specification

## 1. Data Invariants
1. A `users/{userId}` document contains PII (`email`, `address`, `whatsapp`) and can ONLY be read (`get`/`list`) by its owner (`request.auth.uid == userId`) or a verified administrator (`isAdmin()`).
2. Non-admin users can NEVER set or modify `role` on `users/{userId}` (except bootstrap admin `sabiq1398@gmail.com` with `email_verified == true`), and can NEVER write to `/admins/{userId}`.
3. Non-admin users can NEVER modify `address`, `instagram`, `whatsapp`, or `bio` on `users/{userId}` (preserving `guard_profile_contact_updates` from `data.sql`).
4. A `memories/{memoryId}` document can ONLY be created or updated by a verified administrator, MUST reference an existing `galleries/{galleryId}` document, and MUST keep `user_id` and `created_at` immutable after creation.
5. A `memories/{memoryId}/photos/{photoId}` document can ONLY be created or deleted by the parent memory owner or an admin, and MUST verify the parent `/memories/{memoryId}` exists.
6. Every `create` and `update` uses `request.time` for server timestamps (`created_at`, `updated_at`, `last_active_at`, `applied_at`).
7. Every `allow list` explicitly evaluates `resource.data` or `isAdmin()`—no blanket `isSignedIn()` reads exist.
8. Every `users/{userId}` creation requires `existsAfter(/databases/$(database)/documents/user_profiles/$(userId))` for atomic profile projection sync.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Self-Assigned Admin Role on Signup**: Non-bootstrap user creates `/users/{uid}` with `role: "admin"`.
2. **Privilege Escalation Update**: Regular user updates `/users/{uid}` changing `role` from `"user"` to `"admin"`.
3. **Direct Admin Marker Injection**: Non-admin user creates `/admins/{uid}` directly.
4. **Ghost Field / Shadow Update**: Admin or user includes an undeclared field `isVerified: true` in `/memories/{id}` or `/users/{uid}`.
5. **PII Blanket Read / Scraping**: Regular user attempts `get(/users/{otherUid})` or `list(/users)` without `uid == request.auth.uid`.
6. **Spoofed Email Unverified Admin**: User with `email: "sabiq1398@gmail.com"` and `email_verified: false` attempts admin write.
7. **Non-Admin Contact Tampering**: Regular user updates their own `address`, `instagram`, `whatsapp`, or `bio` on `/users/{uid}`.
8. **Orphaned Memory Creation**: Admin creates `/memories/{id}` with a non-existent `gallery_id: "nonexistent-gallery"`.
9. **Identity Spoofing on Activity Log**: User creates `/activity_logs/{id}` with `user_id: "{otherUid}"`.
10. **Immutable Field Tampering**: Admin updates `/memories/{id}` modifying `created_at` or `user_id`.
11. **Path Variable Poisoning**: User attempts write to `/memories/invalid$id!` or a 200-char ID.
12. **Client Timestamp Forgery**: User creates `/activity_logs/{id}` with a backdated `created_at` instead of `request.time`.
