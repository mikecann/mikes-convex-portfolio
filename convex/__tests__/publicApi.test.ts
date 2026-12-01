import { describe, expect, it } from "vitest";

// Every public mutation or action can be called by anyone holding the
// deployment URL, which ships in the frontend bundle. Writes and anything that
// spends third-party API quota must be internal, or check the admin session
// token. Adding to this list means confirming the new function is protected.
const ALLOWED_PUBLIC_WRITES = [
  "admin:askJevAboutUndecided",
  "admin:clearAllProjects",
  "admin:deleteProject",
  "admin:sendTestEmail",
  "admin:setProjectHidden",
  "admin:setVideoIsMikes",
  "admin:triggerGitHubRefresh",
  "admin:triggerStackRefresh",
  "admin:triggerXRefresh",
  "admin:triggerYouTubeRefresh",
  "admin:updateProjectLinks",
  "auth:login",
  "auth:logout",
];

// Public queries are readable by anyone too, so admin reads must check the
// session token (admin:getAllContent does). Adding to this list means
// confirming the new query only returns what's meant to be public.
const ALLOWED_PUBLIC_QUERIES = [
  "admin:getAllContent",
  "articles:list",
  "auth:verifySession",
  "codeContributions:list",
  "projects:list",
  "tweets:list",
  "videos:list",
  "videos:stats",
  "videos:statsByType",
];

type RegisteredFunction = {
  isPublic?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
};

const modules = import.meta.glob<Record<string, unknown>>(
  ["../**/*.ts", "!../_generated/**", "!../__tests__/**", "!../*.config.ts"],
  { eager: true }
);

function publicFunctions(kind: (fn: RegisteredFunction) => boolean | undefined) {
  const names: string[] = [];
  for (const [path, exports] of Object.entries(modules)) {
    const moduleName = path.replace(/^\.\.\//, "").replace(/\.ts$/, "");
    for (const [exportName, value] of Object.entries(exports)) {
      const fn = value as RegisteredFunction | null;
      if (fn?.isPublic && kind(fn)) {
        names.push(`${moduleName}:${exportName}`);
      }
    }
  }
  return names.sort();
}

describe("public API surface", () => {
  it("only exposes protected admin and auth functions as public writes", () => {
    expect(publicFunctions((fn) => fn.isMutation || fn.isAction)).toEqual(
      ALLOWED_PUBLIC_WRITES
    );
  });

  it("only exposes the listed queries", () => {
    expect(publicFunctions((fn) => fn.isQuery)).toEqual(ALLOWED_PUBLIC_QUERIES);
  });
});
