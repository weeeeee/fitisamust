import { pgTable, serial, text, timestamp, boolean, integer } from "drizzle-orm/pg-core";

// Durable member accounts. Members gain access to the member portal, forum and
// bonus content by purchasing the eBook through Stripe Checkout.
export const members = pgTable("members", {
  id: serial().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  password: text().notNull(),
  purchaseDate: timestamp("purchase_date").defaultNow(),
  resetToken: text("reset_token"),
  resetTokenExpires: text("reset_token_expires"),
  requiresPasswordChange: boolean("requires_password_change").notNull().default(false),
  isModerator: boolean("is_moderator").notNull().default(false),
  forumUsername: text("forum_username"),
  forumPassword: text("forum_password"),
});

// One row per completed Stripe Checkout session, so a payment is only ever
// processed once (webhook and success-page verification can both fire).
export const purchases = pgTable("purchases", {
  id: serial().primaryKey(),
  stripeSessionId: text("stripe_session_id").notNull().unique(),
  memberId: integer("member_id").references(() => members.id),
  email: text().notNull(),
  amountTotal: integer("amount_total"),
  currency: text(),
  createdAt: timestamp("created_at").defaultNow(),
});
