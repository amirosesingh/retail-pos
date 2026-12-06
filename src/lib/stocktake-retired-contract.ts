import { z } from "zod";

export const stocktakeIdSchema = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
export const stocktakeDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const stocktakeInstantSchema = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/);
export const stocktakeQuantitySchema = z.string().regex(/^(?:0|[1-9][0-9]{0,37})$/);
export const retiredTerminalIdsSchema = z.array(stocktakeIdSchema).min(1).max(16).refine(ids =>
  ids.every((id, index) => index === 0 || id > ids[index - 1]));
export const retiredOpeningReasonSchema = z.string().trim().min(12).max(500);
const branchId = z.string().min(1).max(128);
const stocktakeId = stocktakeIdSchema;
const instant = stocktakeInstantSchema;
const digest = stocktakeDigestSchema;
const scoped = { branchId };

export const stocktakeFenceProofSchema = z.object({
  terminalId: stocktakeId, databaseId: stocktakeId, challengeId: stocktakeId, fenceGeneration: stocktakeId,
  localFencedAt: instant, localExpiresAt: instant,
}).strict();

const roster = z.array(z.object({
  id: stocktakeId, name: z.string(), sku: z.string().nullable(), barcode: z.string().nullable(),
  owner_store_id: z.string().nullable(),
}).strict()).max(10_000).refine(rows => rows.every((row, index) => index === 0 || row.id > rows[index - 1].id));
const counts = z.array(z.tuple([stocktakeId, stocktakeQuantitySchema])).max(10_000);
export const stocktakeReviewSchema = z.object({
  ...scoped, stocktakeId, cutoff: instant, evidenceHash: digest, rosterHash: digest, witnessId: stocktakeId,
  roster, physicalCounts: counts, correctionMovements: z.array(stocktakeId).max(10_000),
}).strict().refine(review => review.physicalCounts.length === review.roster.length &&
  review.roster.every(({ id }, index) => review.physicalCounts[index]?.[0] === id));

const verifiedOpeningSchema = z.object({
  ...scoped, state: z.literal("already_verified"), baselineId: stocktakeId, cutoff: instant,
  stocktakeId: stocktakeId.optional(), fenceGeneration: stocktakeId.optional(),
}).strict();
export const retiredOpeningAuthorizationSchema = z.union([
  verifiedOpeningSchema,
  z.object({ ...scoped, stocktakeId, projectOrigin: z.string().url(), leaseIssuedAt: instant, leaseExpiresAt: instant }).strict(),
]);
export const retiredOpeningPublicationSchema = z.object({
  ...scoped, baselineId: stocktakeId, cutoff: instant, publishedAt: instant, verificationState: z.literal("verified"),
  custodyHash: digest, coverageFrom: instant, coverageThrough: instant,
}).strict().refine(opening => opening.coverageFrom === opening.cutoff && opening.coverageThrough === opening.cutoff);

const retiring = { ...scoped, retiredTerminalIds: retiredTerminalIdsSchema };
const active = { ...retiring, stocktakeId, leaseExpiresAt: instant, canCount: z.boolean(), canReview: z.boolean(),
  retiredReason: retiredOpeningReasonSchema, retiredApprovalHash: digest };
export const retiredOpeningScopeSchema = z.union([
  z.object({ ...scoped, state: z.literal("not_available"), retiredTerminalIds: z.tuple([]) }).strict(),
  z.object({ ...retiring, state: z.literal("needs_review") }).strict(),
  z.object({ ...retiring, state: z.literal("window_closed") }).strict(),
  verifiedOpeningSchema.extend({ retiredTerminalIds: z.tuple([]) }).refine(opening =>
    !opening.fenceGeneration || opening.stocktakeId === opening.baselineId),
  z.object({ ...retiring, state: z.literal("lease_ended"), stocktakeId, previousApprovalSince: instant, canRestart: z.boolean().optional() }).strict(),
  z.object({ ...active, state: z.literal("draining") }).strict().refine(state => !state.canReview),
  z.object({ ...active, state: z.literal("counting"), rosterHash: digest.optional(), cutoff: instant.optional(), roster: roster.optional() })
    .strict().refine(state => !state.canReview && (!state.canCount || Boolean(state.rosterHash && state.cutoff && state.roster))),
  z.object({ ...active, state: z.literal("awaiting_review") }).strict().refine(state => !state.canCount),
]);
export type RetiredOpeningScope = z.infer<typeof retiredOpeningScopeSchema>;
export type StocktakeReview = z.infer<typeof stocktakeReviewSchema>;
