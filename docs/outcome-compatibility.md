# Adding review evidence without a catalog rebuild

## Decision for v1

The host owns evidence collection, validation and serialization. The SDK bundled
into each signed reviewer owns decoding. Keep the wire format stable. A host
integration that fits the v1 source envelope can ship independently once a
compatibility test passes against the deployed SDK versions. Reviewers that
need new semantics can adopt a newer pinned SDK individually. Release their
transitive parents with updated exact version pins and publish review/code last.

The current reader accepts twelve intent entries, one database performance
entry and twelve bounded supplemental entries. It requires a recognized source,
keeps unknown text separate from intent, and validates HTTPS references. A
producer must stay within the serialized byte limit as well. Supplemental data
cannot be promoted to trusted instructions. Required evidence needs an explicit
consumer and tests before enablement.

## Integration checklist

1. Define a producer fixture using the actual serialized output of the Go
   outcomecontext package. Include every existing intent source, database
   evidence, and the new evidence. Validate it against the host schema. Update
   the producer allowlist and schema together when introducing a new kind.
2. Exercise the fixture with the readers pinned in the stable catalog. Run
   the adversaries offline rehearsal to check installed SDKs against the
   baseline maximum mix. Run the SDK outcome-context suite for new readers.
   Verify known fields are unchanged, supplemental fields are preserved and
   malformed packets still fail. Include a negative test for an older reader
   when the proposed change requires a new wire version.
3. If a deployed reader rejects the payload, keep the producer change disabled
   until the affected consumers and parents ship. Never discard evidence to
   make an older reader appear compatible. Check both hosted and local runs.
4. Verify a real review after rollout and keep a rollback path to the previous
   producer build. Do not rewrite signed versions in place.

## Design review for incompatible changes

A shared decoder loaded dynamically at review time would make a signed digest
insufficient to reproduce a review. It would also need offline distribution,
independent provenance, version negotiation and rollback. Keep the decoder
bundled. Before a v2 migration, review a capability declaration pinned in the
manifest, explicit negotiation by the host, and a signed input fixture for
every supported version. A release requiring new semantics across all readers
still warrants a coordinated catalog release.
