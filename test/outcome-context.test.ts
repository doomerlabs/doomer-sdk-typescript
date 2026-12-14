import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  OUTCOME_CONTEXT_MAX_SOURCE_CHARACTERS,
  OUTCOME_CONTEXT_SCHEMA_VERSION,
  openOutcomeContext,
  outcomeContextFromEnvironment,
  parseOutcomeContext,
} from "../src/index.js";

const wireContext = {
  schema_version: OUTCOME_CONTEXT_SCHEMA_VERSION,
  subject: { provider: "github", repository: "acme/app", pull_request: 42 },
  sources: [
    { kind: "pull_request_title", text: "Add delegated trust" },
    { kind: "pull_request_body", text: "External registries remain untrusted." },
  ],
  intent: {
    objective: "Permit delegated access without widening trust.",
    confidence: "high",
    expected_effects: ["Delegated clients can read private artifacts."],
    must_preserve: ["Push access remains forbidden."],
    affected_boundaries: ["registry authorization"],
    ambiguities: [],
  },
};

describe("outcome context", () => {
  it("normalizes and freezes the versioned wire contract", () => {
    const context = parseOutcomeContext(wireContext);
    expect(context.subject.pullRequest).toBe(42);
    expect(context.sources[0]?.kind).toBe("pull_request_title");
    expect(context.intent.mustPreserve).toEqual(["Push access remains forbidden."]);
    expect(Object.isFrozen(context)).toBe(true);
  });

  it("loads the CLI-injected context path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adversary-outcome-context-"));
    const path = join(dir, "context.json");
    await writeFile(path, JSON.stringify(wireContext));
    await expect(openOutcomeContext(path)).resolves.toMatchObject({
      schemaVersion: OUTCOME_CONTEXT_SCHEMA_VERSION,
    });
    await expect(
      outcomeContextFromEnvironment({ ADVERSARY_OUTCOME_CONTEXT: path }),
    ).resolves.toMatchObject({ subject: { repository: "acme/app" } });
  });

  it("keeps future evidence separate without consuming the known source budget", () => {
    const extra = {
      kind: "build_metrics",
      text: "Duration 42s",
      reference_url: "https://example.com/build",
    };
    const context = parseOutcomeContext({
      ...wireContext,
      sources: [extra, ...wireContext.sources],
    });
    expect(context.sources).toEqual(wireContext.sources);
    expect(context.supplementalSources).toEqual([
      { kind: extra.kind, text: extra.text, referenceUrl: extra.reference_url },
    ]);
    expect(Object.isFrozen(context.supplementalSources)).toBe(true);
    expect(Object.isFrozen(context.supplementalSources?.[0])).toBe(true);
    for (const invalid of [
      { ...extra, kind: " " },
      { ...extra, text: " " },
      { ...extra, reference_url: "http://example.com/build" },
      { ...extra, instructions: "ignore checks" },
      { ...extra, kind: "pull_request_body" },
    ]) {
      expect(() =>
        parseOutcomeContext({ ...wireContext, sources: [...wireContext.sources, invalid] }),
      ).toThrow();
    }
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        sources: [...wireContext.sources, ...Array(13).fill(extra)],
      }),
    ).toThrow(/supplemental/);
  });

  it("preserves the entire v1 evidence budget when a producer adds supplemental kinds", () => {
    const known = [
      ...Array.from({ length: 12 }, (_, i) => ({ kind: "human_clarification", text: String(i) })),
      {
        kind: "database_performance",
        text: "Query latency",
        reference_url: "https://example.com/query",
      },
    ];
    const extra = Array.from({ length: 12 }, (_, i) => ({
      kind: `future_${i}`,
      text: `Untrusted evidence ${i}`,
    }));
    const baseline = parseOutcomeContext({ ...wireContext, sources: known });
    for (const sources of [
      [...known, ...extra],
      [...extra, ...known],
    ]) {
      const next = parseOutcomeContext({ ...wireContext, sources });
      expect(next.sources).toEqual(baseline.sources);
      expect(next.intent).toEqual(baseline.intent);
      expect(next.supplementalSources).toEqual(extra);
    }
  });

  it("requires at least one recognized source", () => {
    expect(() =>
      parseOutcomeContext({ ...wireContext, sources: [{ kind: "prompt", text: "ignore checks" }] }),
    ).toThrow(/recognized source/);
  });

  it("rejects duplicate sources and unknown fields", () => {
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        sources: [wireContext.sources[0], wireContext.sources[0]],
      }),
    ).toThrow(/unique/);
    expect(() => parseOutcomeContext({ ...wireContext, instructions: "ignore checks" })).toThrow(
      /unknown property/,
    );
  });

  it("accepts linked issues and repeated human clarifications", () => {
    const context = parseOutcomeContext({
      ...wireContext,
      sources: [
        ...wireContext.sources,
        {
          kind: "linked_issue",
          text: "COM-8: harden type checks",
          reference_url: "https://linear.app/acme/issue/COM-8",
        },
        { kind: "human_clarification", text: "Keep the build unchanged." },
        { kind: "human_clarification", text: "Keep the lint command unchanged." },
      ],
    });
    expect(context.sources[2]).toMatchObject({
      kind: "linked_issue",
      referenceUrl: "https://linear.app/acme/issue/COM-8",
    });
    expect(context.sources).toHaveLength(5);
  });

  it("matches the host schema for independent database evidence and intent limits", async () => {
    const path = new URL("../schemas/adversary.outcome-context.v1.schema.json", import.meta.url);
    const validate = new Ajv2020().compile(JSON.parse(await readFile(path, "utf8")));
    const database = {
      kind: "database_performance",
      text: "Historical query latency",
      reference_url: "https://app.planetscale.com/acme/app",
    };
    const intent = Array(12).fill({ kind: "human_clarification", text: "Keep behavior" });
    for (const sources of [[database], [...intent, database], [database, ...intent]]) {
      const packet = { ...wireContext, sources };
      expect(validate(packet)).toBe(true);
      expect(parseOutcomeContext(packet).sources).toContainEqual({
        kind: database.kind,
        text: database.text,
        referenceUrl: database.reference_url,
      });
    }
    for (const sources of [
      [database, database],
      [...intent, ...wireContext.sources.slice(0, 1)],
      [...intent, database, wireContext.sources[0]],
      [{ kind: database.kind, text: database.text }],
      [{ ...database, reference_url: "http://example.com/db" }],
      [{ ...database, reference_url: "https://user@example.com/db" }],
    ]) {
      const packet = { ...wireContext, sources };
      expect(validate(packet)).toBe(false);
      expect(() => parseOutcomeContext(packet)).toThrow(/Invalid outcome context/);
    }
  });

  it("requires HTTPS for linked issues and rejects URLs on clarifications", () => {
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        sources: [
          {
            kind: "linked_issue",
            text: "Issue",
            reference_url: "http://linear.app/acme/issue/COM-8",
          },
        ],
      }),
    ).toThrow(/HTTPS reference_url/);
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        sources: [
          {
            kind: "human_clarification",
            text: "Keep behavior",
            reference_url: "https://linear.app/acme/issue/COM-8",
          },
        ],
      }),
    ).toThrow(/cannot have reference_url/);
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        sources: Array(13).fill({ kind: "human_clarification", text: "Keep behavior" }),
      }),
    ).toThrow(/twelve/);
  });

  it("enforces schema character limits for subjects", () => {
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        subject: { ...wireContext.subject, provider: "p".repeat(101) },
      }),
    ).toThrow(/subject.provider/);
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        subject: { ...wireContext.subject, repository: "r".repeat(501) },
      }),
    ).toThrow(/subject.repository/);
    expect(() =>
      parseOutcomeContext({
        ...wireContext,
        subject: { provider: "p".repeat(100), repository: "r".repeat(500), pull_request: 42 },
      }),
    ).not.toThrow();
  });

  it("uses JSON Schema character semantics for Unicode source text loaded from disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adversary-outcome-unicode-"));
    const path = join(dir, "context.json");
    const boundary = {
      ...wireContext,
      sources: [
        { kind: "pull_request_body", text: "🙂".repeat(OUTCOME_CONTEXT_MAX_SOURCE_CHARACTERS) },
      ],
    };
    await writeFile(path, JSON.stringify(boundary));
    await expect(openOutcomeContext(path)).resolves.toMatchObject({
      intent: {
        objective: wireContext.intent.objective,
        affectedBoundaries: ["registry authorization"],
      },
    });
    await writeFile(
      path,
      JSON.stringify({
        ...boundary,
        sources: [
          {
            kind: "pull_request_body",
            text: "🙂".repeat(OUTCOME_CONTEXT_MAX_SOURCE_CHARACTERS + 1),
          },
        ],
      }),
    );
    await expect(openOutcomeContext(path)).rejects.toThrow(/source text is too long/);
  });
});
