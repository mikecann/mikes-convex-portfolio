import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";

// Simple auth using environment variables
const ADMIN_EMAIL = "mike.cann@gmail.com";

// Login mutation - checks email and password
export const login = mutation({
  args: {
    email: v.string(),
    password: v.string(),
  },
  handler: async (ctx, { email, password }) => {
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminPassword) {
      throw new ConvexError("Admin password not configured");
    }

    // ConvexError so the reason reaches the login page; production hides the
    // message of a plain Error. Email case doesn't matter (iPads capitalise it).
    if (email.trim().toLowerCase() !== ADMIN_EMAIL) {
      throw new ConvexError("Invalid credentials");
    }

    if (password !== adminPassword) {
      throw new ConvexError("Invalid credentials");
    }

    // Expired sessions are only ever left behind, so tidy them up here
    const expired = await ctx.db
      .query("sessions")
      .filter((q) => q.lt(q.field("expiresAt"), Date.now()))
      .take(100);
    for (const session of expired) await ctx.db.delete("sessions", session._id);

    // Create a simple session token
    const sessionToken = crypto.randomUUID();
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days

    await ctx.db.insert("sessions", {
      token: sessionToken,
      email: ADMIN_EMAIL,
      expiresAt,
    });

    return { token: sessionToken, email: ADMIN_EMAIL };
  },
});

// Verify session
export const verifySession = query({
  args: {
    token: v.string(),
  },
  handler: async (ctx, { token }) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();

    if (!session) {
      return null;
    }

    // Check if expired (just return null, cleanup will happen in logout or login)
    if (session.expiresAt < Date.now()) {
      return null;
    }

    return { email: session.email };
  },
});

// Logout
export const logout = mutation({
  args: {
    token: v.string(),
  },
  handler: async (ctx, { token }) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();

    if (session) {
      await ctx.db.delete("sessions", session._id);
    }
  },
});
