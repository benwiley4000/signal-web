Signal Web avatar support patch
================================

This patch adds locally cached contact and group avatars using the existing
signal-cli-rest-api endpoints:

  GET /v1/contacts/{number}/{uuid}/avatar
  GET /v1/groups/{number}/{groupid}/avatar

It keeps avatar files separate from encrypted message-attachment blobs, stores
cache metadata in SQLite, serves images through an authenticated Signal Web
route, and displays them in the conversation list, chat header, group member
list, group sender icons, and search results.

Install
-------

1. Extract this ZIP into the root of your signal-web repository, preserving the
   src/ and web/ directories. It contains complete replacements for the listed
   files and new files for the avatar repository, route, and React component.

2. From the signal-web repository root, run:

     python3 apply-ui-changes.py

   This makes the small, targeted edits to the existing Chat.tsx and appends
   the avatar-container CSS rules to the five existing CSS modules. The script
   checks each expected source fragment and refuses ambiguous edits.

3. Rebuild the web frontend and restart the Signal Web service using your usual
   workflow. The existing SQLite database is migrated additively to schema v7;
   no message, attachment, contact, or conversation history is deleted.

4. When the Signal receiver connects, ProfileService refreshes contact and
   group metadata and retrieves avatar images. Successful and empty-avatar
   results are cached for 24 hours. Temporary fetch failures are retried after
   five minutes. Avatar files are stored under:

     <attachmentDir>/avatars/

5. After each profile refresh, the server broadcasts a conversation update so
   connected browsers reload avatar URLs (and the open thread's newest page).
   Look in the server logs for lines beginning with [avatar] if an upstream
   fetch fails. The frontend falls back to the existing initials/group icon if
   no image is cached or the image cannot be loaded.

Notes
-----

- The image route is authenticated and only serves content-hash filenames
  registered in the avatar_cache table. Images are decrypted only when served;
  cached avatar files are encrypted at rest.
- Avatar URLs are content-addressed, so an updated avatar gets a new URL and
  browser caching does not leave an old image stuck in the UI.
- The implementation fetches contact avatars by UUID (not phone number) and
  group avatars by the normalized group id.
- Your own profile avatar is not included in this pass; this patch covers
  contacts and groups.
- If the installed signal-cli-rest-api image is old and lacks these avatar
  endpoints, update it to a build that includes the documented routes. The
  relevant requests can be tested directly against the REST API before
  rebuilding Signal Web.

Files replaced
--------------

src/app/main.ts
src/api/rest.ts
src/profile/service.ts
src/signal/client.ts
src/store/schema.ts
src/store/store.ts
web/src/api/types.ts
web/src/components/ConversationList.tsx
web/src/components/Message.tsx
web/src/components/ConversationInfo.tsx
web/src/components/SearchResults.tsx

New files
---------

src/api/avatars.ts
src/store/avatars.ts
web/src/components/Avatar.tsx
web/src/components/Avatar.module.css
