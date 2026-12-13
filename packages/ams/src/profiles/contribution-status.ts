import { z } from "zod";
import { digest, timestamp } from "../primitives.js";
const receipt=z.string().length(36).regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const review=z.enum(["received","quarantined","reviewing","accepted","rejected"]);
const hint=z.enum(["await_owner_review","no_further_action","publication_unavailable","review_optional_publication_consent",
  "await_owner_plan","review_and_confirm_plan","await_owner_dispatch","publication_consent_withdrawn","publication_outcome_unknown","draft_verified"]);
export const contributionStatusInput=z.strictObject({receipt_id:receipt,fixture_digest:digest});
export const contributionStatusOutput=contributionStatusInput.extend({
  report_schema_version:z.literal(1),review_status:review,reported_updated_at:timestamp,
  reported_published:z.boolean().nullable(),reported_applied:z.literal(false),reported_next_action:hint.nullable(),
  publication_authorized:z.literal(false),publication_verified:z.literal(false),remote_authenticated:z.literal(false),
  hint_authority:z.literal("ADVISORY_ONLY"),evidence_mode:z.literal("SYNTHETIC_HTTP_FIXTURE"),
  simulated_http_calls:z.literal(1),external_http_calls:z.literal(0),
}).refine(v=>{
  if(v.reported_published!==false&&v.review_status!=="accepted")return false;
  const h=v.reported_next_action;
  if(h===null)return true;
  if(v.reported_published===true)return h==="draft_verified";
  if(v.reported_published===null)return h==="publication_outcome_unknown";
  if(v.review_status==="rejected")return h==="no_further_action";
  if(v.review_status!=="accepted")return h==="await_owner_review";
  return ["no_further_action","publication_unavailable","review_optional_publication_consent","await_owner_plan",
    "review_and_confirm_plan","await_owner_dispatch","publication_consent_withdrawn"].includes(h);
});
