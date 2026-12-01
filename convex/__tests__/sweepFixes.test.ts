import { convexTest } from "convex-test";
import aggregate from "@convex-dev/aggregate/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { firstJsonArray } from "../lib/extractProjects";
import { sourceKey } from "../model/projects";

const modules = import.meta.glob("../**/*.ts");

// Serves the Stack author page and article pages from a table; anything else 404s
function stubFetch(pages: Record<string, { status: number; body: string }>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const page = pages[url];
      return new Response(page?.body ?? "not found", { status: page?.status ?? 404 });
    }),
  );
}

const AUTHOR = "https://stack.convex.dev/author/mike-cann";

function articlePage(title: string, date?: string) {
  return {
    status: 200,
    body: `<html><head><meta property="og:title" content="${title}"><meta property="og:description" content="About ${title}"></head>
      <body>${date ? `<span title="${date}">x</span>` : ""}<p>No links here.</p></body></html>`,
  };
}

describe("stack refresh", () => {
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("imports articles whose slug starts with a digit", async () => {
    const t = convexTest(schema, modules);
    stubFetch({
      [AUTHOR]: {
        status: 200,
        body: `<a href="/7-new-convex-components">7 new components</a> <a href="/static-hosting">Static hosting</a>`,
      },
      "https://stack.convex.dev/7-new-convex-components": articlePage("7 New Convex Components", "May 1, 2025"),
      "https://stack.convex.dev/static-hosting": articlePage("Static Hosting", "June 2, 2025"),
    });

    await t.action(internal.stack.refresh, {});

    const slugs = (await t.query(api.articles.list)).map((a) => a.slug).sort();
    expect(slugs).toEqual(["7-new-convex-components", "static-hosting"]);
  });

  it("keeps an article's title, description and date when its page fails to load", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.articles.add, {
      slug: "static-hosting",
      title: "Static Hosting for Convex Apps",
      description: "The real description",
      publishedAt: "2025-06-02T00:00:00.000Z",
      url: "https://stack.convex.dev/static-hosting",
    });
    stubFetch({
      [AUTHOR]: { status: 200, body: `<a href="/static-hosting">Static hosting</a>` },
      "https://stack.convex.dev/static-hosting": { status: 503, body: "busy" },
    });

    await t.action(internal.stack.refresh, {});

    const [article] = await t.query(api.articles.list);
    expect(article).toMatchObject({
      title: "Static Hosting for Convex Apps",
      description: "The real description",
      publishedAt: "2025-06-02T00:00:00.000Z",
    });
  });

  it("dates the projects in an undated article by the stored date, not now", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.articles.add, {
      slug: "static-hosting",
      title: "Static Hosting",
      description: "The real description",
      publishedAt: "2025-06-02T00:00:00.000Z",
      url: "https://stack.convex.dev/static-hosting",
    });
    stubFetch({
      [AUTHOR]: { status: 200, body: `<a href="/static-hosting">Static hosting</a>` },
      "https://stack.convex.dev/static-hosting": {
        status: 200,
        body: `<html><head><meta property="og:title" content="Static Hosting"></head>
          <body><a href="https://github.com/mikecann/static-hosting-demo">code</a></body></html>`,
      },
    });

    await t.action(internal.stack.refresh, {});

    const projects = await t.query(api.projects.list);
    expect(projects.length).toBeGreaterThan(0);
    expect(projects.map((p) => p.publishedAt)).toEqual(projects.map(() => "2025-06-02T00:00:00.000Z"));
  });

  it("keeps an article's stored date when its page has no date on it", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.articles.add, {
      slug: "static-hosting",
      title: "Static Hosting",
      description: "The real description",
      publishedAt: "2025-06-02T00:00:00.000Z",
      url: "https://stack.convex.dev/static-hosting",
    });
    stubFetch({
      [AUTHOR]: { status: 200, body: `<a href="/static-hosting">Static hosting</a>` },
      "https://stack.convex.dev/static-hosting": articlePage("Static Hosting, Renamed"),
    });

    await t.action(internal.stack.refresh, {});

    const [article] = await t.query(api.articles.list);
    expect(article.title).toBe("Static Hosting, Renamed");
    expect(article.publishedAt).toBe("2025-06-02T00:00:00.000Z");
  });
});

describe("project dedupe", () => {
  const base = {
    sourceType: "article" as const,
    sourceId: "components",
    extractedAt: "2025-01-01T00:00:00.000Z",
  };

  it("keeps two similarly named projects from different repos apart", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.projects.upsert, {
      ...base,
      name: "Convex Workflow",
      sourceUrl: "https://github.com/get-convex/workflow",
    });
    await t.mutation(internal.projects.upsert, {
      ...base,
      name: "Convex Workpool",
      sourceUrl: "https://github.com/get-convex/workpool",
    });

    const names = (await t.query(api.projects.list)).map((p) => p.name).sort();
    expect(names).toEqual(["Convex Workflow", "Convex Workpool"]);
  });

  it("still merges a renamed project from the same repo", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.projects.upsert, {
      ...base,
      name: "EffectSim",
      sourceUrl: "https://github.com/mikecann/effect-sim",
    });
    await t.mutation(internal.projects.upsert, {
      ...base,
      name: "Effect Sim",
      sourceUrl: "https://github.com/mikecann/effect-sim/tree/main",
    });

    const projects = await t.query(api.projects.list);
    expect(projects).toHaveLength(1);
  });
});

describe("projects from videos", () => {
  it("doesn't add a project for a video that is no longer Mike's", async () => {
    const t = convexTest(schema, modules);
    const video = await t.mutation(internal.videos.add, {
      youtubeId: "vid1",
      title: "Someone else's video",
      description: "https://github.com/someone/thing",
      thumbnailUrl: "https://example.com/t.jpg",
      publishedAt: "2025-01-01T00:00:00Z",
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(video.id, { isMikes: "notMine" });
    });

    // An extraction that started while it was still "mine" lands afterwards
    await t.mutation(internal.projects.upsert, {
      name: "Thing",
      sourceUrl: "https://github.com/someone/thing",
      sourceType: "video",
      sourceId: "vid1",
      extractedAt: "2025-01-01T00:00:00.000Z",
    });

    expect(await t.query(api.projects.list)).toEqual([]);
  });
});

describe("refreshing a video", () => {
  it("doesn't throw for a 'mine' video that's missing from the stats aggregates", async () => {
    const t = convexTest(schema, modules);
    aggregate.register(t, "videoViews");
    aggregate.register(t, "videoLikes");
    aggregate.register(t, "videoComments");
    // How older "mine" videos look: in the table but never added to the aggregates
    await t.run(async (ctx) => {
      await ctx.db.insert("videos", {
        youtubeId: "old1",
        title: "Old video",
        description: "",
        thumbnailUrl: "https://example.com/t.jpg",
        publishedAt: "2023-01-01T00:00:00Z",
        viewCount: 10,
        isMikes: "mine",
      });
    });

    await t.mutation(internal.videos.upsert, {
      youtubeId: "old1",
      title: "Old video",
      description: "",
      thumbnailUrl: "https://example.com/t.jpg",
      publishedAt: "2023-01-01T00:00:00Z",
      viewCount: 20,
    });

    const [video] = await t.query(api.videos.list);
    expect(video.viewCount).toBe(20);
  });
});

describe("reading Claude's project list", () => {
  it("stops at the end of the array when a note with a ] follows it", () => {
    const text = 'Here you go:\n[{"name":"A [beta]","description":"x"}]\n\nNote: see [1] for more.';
    expect(JSON.parse(firstJsonArray(text)!)).toEqual([{ name: "A [beta]", description: "x" }]);
  });

  it("handles escaped quotes inside strings", () => {
    expect(firstJsonArray('[{"name":"say \\"hi]\\""}] trailing ]')).toBe('[{"name":"say \\"hi]\\""}]');
  });

  it("skips a bracketed note before the array", () => {
    const text = 'From the video [00:00] and [1]:\n[{"name":"EffectSim","description":"x"}]';
    expect(JSON.parse(firstJsonArray(text)!)).toEqual([{ name: "EffectSim", description: "x" }]);
  });

  it("skips an empty or nested list before the real one, but takes [] as an answer", () => {
    const text = 'Not [] or [[1]], found: [{"name":"A","description":"x"}]';
    expect(JSON.parse(firstJsonArray(text)!)).toEqual([{ name: "A", description: "x" }]);
    expect(firstJsonArray("None: []")).toBe("[]");
  });

  it("returns null with no array", () => {
    expect(firstJsonArray("nothing here")).toBeNull();
  });
});

describe("sourceKey", () => {
  it("treats variants of one repo as the same", () => {
    const keys = [
      "https://github.com/Mikecann/Effect-Sim",
      "https://github.com/mikecann/effect-sim.git",
      "http://www.github.com/mikecann/effect-sim/tree/main",
      "https://github.com/mikecann/effect-sim/",
    ].map(sourceKey);
    expect(new Set(keys).size).toBe(1);
    expect(sourceKey("https://gitlab.com/u/tool.git")).toBe(sourceKey("https://gitlab.com/u/tool/?ref=yt"));
  });

  it("tells different repos apart", () => {
    expect(sourceKey("https://github.com/get-convex/workflow")).not.toBe(
      sourceKey("https://github.com/get-convex/workpool")
    );
  });
});

describe("admin content", () => {
  // An open admin tab outlives its session: verifySession isn't re-run as time
  // passes, but getAllContent re-runs on the next data change. A throw there
  // unmounted the whole page; null lets it go back to login.
  it("returns null, not a throw, once the session has expired", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("sessions", {
        token: "old",
        email: "mike.cann@gmail.com",
        expiresAt: Date.now() - 1000,
      });
    });
    await expect(t.query(api.admin.getAllContent, { token: "old" })).resolves.toBeNull();
    await expect(t.query(api.admin.getAllContent, { token: "never-issued" })).resolves.toBeNull();
  });

  it("still returns content for a live session", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("sessions", {
        token: "live",
        email: "mike.cann@gmail.com",
        expiresAt: Date.now() + 60_000,
      });
    });
    const content = await t.query(api.admin.getAllContent, { token: "live" });
    expect(content?.videos).toEqual([]);
  });
});
