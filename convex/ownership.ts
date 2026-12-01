import { getServiceToken } from "convex/server";
import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc } from "./_generated/dataModel";
import { setVideoOwnership } from "./model/videos";
import {
  buildCapCheckRequest,
  buildOwnershipRequest,
  decideOwnership,
  shouldCheckThumbnail,
  EXAMPLES_PER_SIDE,
  DECISIONS_URL,
  probabilityMine,
  type JevChoiceAnswer,
  type OwnershipExample,
  type VideoForJudging,
} from "./lib/ownershipJudge";

const isUndecided = (video: Doc<"videos">) =>
  (video.isMikes ?? "undecided") === "undecided";

// Mike's latest decisions of each kind, which Jev uses as examples. Jev's own calls are
// left out so a mistake can't feed into later ones.
export const recentDecisions = internalQuery({
  args: {},
  handler: async (ctx): Promise<OwnershipExample[]> => {
    const latest = async (isMikes: "mine" | "notMine") => {
      const videos = await ctx.db
        .query("videos")
        .withIndex("by_isMikes", (q) => q.eq("isMikes", isMikes))
        .collect();
      return videos
        .filter((video) => video.ownershipDecidedBy !== "jev")
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
        .slice(0, EXAMPLES_PER_SIDE)
        .map((video) => ({
          title: video.title,
          duration: video.duration,
          categoryId: video.categoryId,
          defaultLanguage: video.defaultLanguage,
          defaultAudioLanguage: video.defaultAudioLanguage,
          wasLiveStream: video.wasLiveStream,
          isMikes,
        }));
    };
    return [...(await latest("mine")), ...(await latest("notMine"))];
  },
});

// Ask Jev about each undecided video, then let Mike know what it did.
export const judgeVideos = internalAction({
  args: { videoIds: v.array(v.id("videos")), notify: v.optional(v.boolean()) },
  handler: async (ctx, { videoIds, notify }) => {
    const examples = await ctx.runQuery(internal.ownership.recentDecisions, {});
    for (const id of videoIds) {
      const video = await ctx.runQuery(internal.videos.getById, { id });
      if (!video || !isUndecided(video)) continue;
      try {
        const pMine = await askJev(video, examples);
        const capProbability = shouldCheckThumbnail(pMine)
          ? await checkThumbnailForCap(video.thumbnailUrl).catch((error) => {
              console.error(`Clef couldn't check the thumbnail of "${video.title}":`, error);
              return undefined;
            })
          : undefined;
        await ctx.runMutation(internal.ownership.applyJevVerdict, {
          id,
          probabilityMine: pMine,
          capProbability,
        });
      } catch (error) {
        // Leave it undecided so it still shows up in the email for Mike.
        console.error(`Jev couldn't judge "${video.title}":`, error);
      }
    }

    if (notify) {
      await ctx.scheduler.runAfter(
        0,
        internal.notifications.sendModerationNotification,
        { newVideoIds: videoIds }
      );
    }
  },
});

export const applyJevVerdict = internalMutation({
  args: {
    id: v.id("videos"),
    probabilityMine: v.number(),
    capProbability: v.optional(v.number()),
  },
  handler: async (ctx, { id, probabilityMine, capProbability }) => {
    const video = await ctx.db.get(id);
    // Mike may have sorted it while Jev was thinking. His decision wins.
    if (!video || !isUndecided(video)) return null;

    await ctx.db.patch(id, {
      jevProbabilityMine: probabilityMine,
      thumbnailCapProbability: capProbability,
    });
    const decision = decideOwnership(probabilityMine, capProbability);
    if (decision !== "undecided") {
      await setVideoOwnership(ctx, video, decision, "jev");
    }
    return decision;
  },
});

// Judging runs every video in one action, so one hung request would otherwise
// use up its time and leave the rest (and the moderation email) undone
// The signal covers reading the body too, not just the headers
async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function askGateway(body: object) {
  const token = await getServiceToken("ai-gateway");
  const { res, json } = await withTimeout(60_000, async (signal) => {
    const res = await fetch(DECISIONS_URL, {
      signal,
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { res, json: await res.json() };
  });
  if (!res.ok) {
    throw new Error(`Decision request failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

async function checkThumbnailForCap(thumbnailUrl: string): Promise<number> {
  const { type, bytes } = await withTimeout(30_000, async (signal) => {
    const res = await fetch(thumbnailUrl, { signal });
    if (!res.ok) throw new Error(`Thumbnail fetch failed (${res.status})`);
    return {
      type: res.headers.get("content-type") ?? "image/jpeg",
      bytes: new Uint8Array(await res.arrayBuffer()),
    };
  });
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  const body = await askGateway(buildCapCheckRequest(`data:${type};base64,${btoa(binary)}`));
  return body.answers.convexCap.noul as number;
}

async function askJev(
  video: VideoForJudging,
  examples: OwnershipExample[]
): Promise<number> {
  const body = await askGateway(buildOwnershipRequest(video, examples));
  return probabilityMine(body.answers.owner as JevChoiceAnswer);
}
