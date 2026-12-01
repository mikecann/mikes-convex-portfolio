# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build and Development Commands

```bash
bun run dev          # Start both Vite (frontend) and Convex (backend) dev servers
bun run build        # Type check and build for production
bun run typecheck    # TypeScript type checking only
bun run lint         # Run ESLint
bun test             # Run tests with Vitest (watch mode)
bun test --run       # Run tests once
```

## Running Single Tests

```bash
bun test convex/__tests__/content.test.ts    # Run specific test file
bun test -t "returns videos"                  # Run tests matching pattern
```

## Development Workflow

- **Always typecheck** before committing: `bun run typecheck`
- **Run tests regularly** during development, especially after modifying Convex functions
- **Write tests** for new Convex queries/mutations in `convex/__tests__/`
- This is a **TypeScript-first** codebase - maintain strict typing, avoid `any`

## Project Architecture

This is a content aggregation app built with **React + Vite** (frontend) and **Convex** (backend). It aggregates content from YouTube and Convex Stack articles for a specific creator.

### Data Flow

1. **Content Sources** (`convex/youtube.ts`, `convex/stack.ts`):
   - `youtube.ts` - Node action that fetches videos from YouTube Data API v3
   - `stack.ts` - Node action that scrapes articles from stack.convex.dev/author/{slug}
   - Both extract GitHub/demo links from content to create project entries

2. **Scheduled Refresh** (`convex/crons.ts`):
   - Hourly cron jobs trigger `youtube:refresh` and `stack:refresh`

3. **Data Layer** (`convex/model/`):
   - `projects.ts` - Project CRUD and link extraction logic (`extractProjectLinks`)
   - `videos.ts`, `articles.ts` - Domain-specific model helpers

4. **API Layer** (`convex/videos.ts`, `convex/articles.ts`, `convex/projects.ts`):
   - Public queries: `list` (filters to show only visible items)
   - Internal mutations: `upsert` (used by refresh actions) and `add` (for tests or `npx convex run`)
   - Never export an unauthenticated public `mutation` or `action`: anyone with the deployment URL can call it. Use `internalMutation`/`internalAction`, or take the admin session `token` and check it: public mutations call `requireAuth`, public actions run `internal.admin.verifyToken` (like `admin.sendTestEmail`). `convex/__tests__/publicApi.test.ts` fails if a public mutation or action appears outside its allowlist.

5. **Ownership** (`convex/ownership.ts`, `convex/lib/ownershipJudge.ts`):
   - After a YouTube refresh finds new videos, `ownership:judgeVideos` asks Jev (TypeSafe's decision model, via the Convex AI Gateway) whether each is Mike's
   - Jev only decides at 90%+ confidence; otherwise the video stays "undecided" for Mike. The moderation email then lists what Jev did
   - When Jev leans "mine" but isn't sure, Cloudflare's Clef (also via the gateway) checks the thumbnail for Mike's black Convex cap, and 97%+ tips it to "mine"
   - Admin and Jev ownership changes go through `setVideoOwnership` in `convex/model/videos.ts`, which keeps the stats aggregates in sync and removes a video's projects when it stops being "mine" (the old `migrateIsHiddenToIsMikes` migrations still patch directly)
   - Backtest results and why upload settings matter: `docs/ownership-backtest.md`

6. **Admin** (`convex/admin.ts`):
   - Protected by email check (`requireAuth` helper)
   - `setVideoIsMikes` - set video ownership status ("mine" or "notMine")
   - `getAllContent` - returns all items for admin review
   - `clearAllProjects` - delete all projects
   - `triggerYouTubeRefresh`, `triggerStackRefresh` - manual refresh

### Frontend Structure

- `src/main.tsx` - Convex provider setup
- `src/pages/Home.tsx` - Public content display
- `src/pages/Login.tsx` - Admin sign-in
- `src/pages/Admin.tsx` - Admin panel (needs a session token)
- `src/components/` - UI components (ContentGrid, ContentCard, FilterBar, etc.)

### Authentication

- No auth provider: `auth:login` (`convex/auth.ts`) checks the admin email and `ADMIN_PASSWORD`, then stores a 7-day session token in the `sessions` table. The browser keeps it in `localStorage` as `authToken`
- Admin functions take that `token`: mutations call `requireAuth`, `getAllContent` returns null for a missing or expired session, actions run `internal.admin.verifyToken`
- Admin access restricted to `mike.cann@gmail.com` in `convex/admin.ts`

### Database Schema

Three tables in `convex/schema.ts`:
- `videos` - indexed by `youtubeId`, `publishedAt`, and `isMikes`
  - `isMikes` field: "undecided" (new videos), "mine" (visible), or "notMine" (hidden)
  - `ownershipDecidedBy`: who sorted it, "mike" or "jev". Missing on undecided videos, and on videos Mike sorted before Jev existed
  - `jevProbabilityMine`: Jev's probability that the video is Mike's, kept even when it was too unsure to decide
  - `thumbnailCapProbability`: Clef's probability that Mike's Convex cap is on the thumbnail, only set when it was checked
  - Only videos with `isMikes === "mine"` are shown publicly
- `articles` - indexed by `slug` and `publishedAt` (always visible, from mike-cann endpoint)
- `projects` - indexed by `name`, `sourceType`, `sourceId`, `sourceUrl`, and `normalizedName`
  - Projects are only created from "mine" content, so always visible
  - Uses fuzzy name matching via `normalizedName` to prevent duplicates

## Environment Variables

See `.env.local.example` for required variables:
- `VITE_CONVEX_URL` - Convex deployment URL
- `YOUTUBE_API_KEY` - YouTube Data API v3 key (set in Convex dashboard)
- `YOUTUBE_CHANNEL_ID` - Target YouTube channel ID
- `STACK_AUTHOR_SLUG` - Author slug for stack.convex.dev
- `ADMIN_PASSWORD` - the admin login password (set in Convex dashboard)

## Testing

Tests use `convex-test` with Vitest. Test files are in `convex/__tests__/` and test Convex functions directly without network calls.
