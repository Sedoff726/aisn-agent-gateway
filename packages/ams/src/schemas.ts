import { z } from "zod";
import { moduleManifest, taskContract, trustProfile } from "./contracts.js";
import { evidenceRef, schemaRef, taskBinding } from "./primitives.js";
import {
  claim, commit, coverage, notice, receipt, resolution, signedEnvelope, start, taskHandle, verdict, witnessEvent,
} from "./records.js";
import { fixtureInput, fixtureOutput, solanaGenesis, solanaInput, solanaOutput } from "./profiles/specimens.js";

import { catalogInput, catalogOutput } from "./profiles/catalog.js";

import { protocolInfoInput, protocolInfoOutput } from "./profiles/protocol-info.js";

import { selfTestFixtureInput, selfTestFixtureOutput } from "./profiles/verify-self-test.js";

import { tokenMintFixtureInput, tokenMintFixtureOutput } from "./profiles/token-mint.js";
import { tokenAccountFixtureInput, tokenAccountFixtureOutput } from "./profiles/token-account.js";
import { programFixtureInput, programFixtureOutput } from "./profiles/program.js";
import { transactionFixtureInput, transactionFixtureOutput } from "./profiles/transaction.js";
import { sponsorStatusInput, sponsorStatusOutput } from "./profiles/sponsor-status.js";
import { contributionStatusInput, contributionStatusOutput } from "./profiles/contribution-status.js";

export const recordSchemas = Object.freeze({
  MODULE_MANIFEST: moduleManifest,
  TASK_CONTRACT: taskContract,
  CLAIM: claim,
  NOTICE: notice,
  WITNESS_EVENT: witnessEvent,
  COVERAGE: coverage,
  RECEIPT: receipt,
  VERDICT: verdict,
  START: start,
  COMMIT: commit,
  TASK_HANDLE: taskHandle,
  SIGNED_ENVELOPE: signedEnvelope,
  TASK_RESOLUTION: resolution,
});

export type RecordKind = keyof typeof recordSchemas;
export type AmsRecord = z.infer<(typeof recordSchemas)[RecordKind]>;

export const portableSchemas = Object.freeze({
  "module-manifest": moduleManifest,
  "task-contract": taskContract,
  "claim": claim,
  "notice": notice,
  "witness-event": witnessEvent,
  "coverage": coverage,
  "receipt": receipt,
  "verdict": verdict,
  "start": start,
  "commit": commit,
  "task-handle": taskHandle,
  "signed-envelope": signedEnvelope,
  "task-resolution": resolution,
  "schema-ref": schemaRef,
  "evidence-ref": evidenceRef,
  "task-binding": taskBinding,
  "trust-profile": trustProfile,
  "solana-inspector-input": solanaInput,
  "solana-inspector-result": solanaOutput,
  "solana-genesis-result": solanaGenesis,
  "fixture-record-input": fixtureInput,
  "fixture-record-result": fixtureOutput,
  "fixture-catalog-input": catalogInput,
  "fixture-catalog-result": catalogOutput,
  "protocol-metadata-input": protocolInfoInput,
  "protocol-metadata-result": protocolInfoOutput,
  "self-test-fixture-input": selfTestFixtureInput,
  "self-test-fixture-result": selfTestFixtureOutput,
  "token-mint-fixture-input": tokenMintFixtureInput,
  "token-mint-fixture-result": tokenMintFixtureOutput,
  "token-account-fixture-input": tokenAccountFixtureInput,
  "token-account-fixture-result": tokenAccountFixtureOutput,
  "program-fixture-input": programFixtureInput,
  "program-fixture-result": programFixtureOutput,
  "transaction-fixture-input": transactionFixtureInput,
  "transaction-fixture-result": transactionFixtureOutput,
  "sponsor-status-fixture-input": sponsorStatusInput,
  "sponsor-status-fixture-result": sponsorStatusOutput,
  "contribution-status-fixture-input": contributionStatusInput,
  "contribution-status-fixture-result": contributionStatusOutput,
});
export type PortableSchemaId = keyof typeof portableSchemas;
