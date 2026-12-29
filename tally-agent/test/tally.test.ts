// TallyPrime side: XML, connection failures, error detection, company
// identification and master transformation. All responses are mocked.
import test from "node:test";
import assert from "node:assert/strict";
import { AgentError } from "../src/errors.ts";
import { decodeTallyBody, readCollectionResponse, TallyClient } from "../src/tally/client.ts";
import { assertSameCompany, identifyCompany } from "../src/tally/company.ts";
import { fetchMasters, resolveGroup, transformMasters } from "../src/tally/masters.ts";
import { buildCollectionRequest, COMPANY_COLLECTION, MASTER_COLLECTIONS } from "../src/tally/schema.ts";
import { at, childText, decodeEntities, escapeXml, parseXml } from "../src/tally/xml.ts";
import { collectionXml, COMPANY_GUID, FakeTally, hangingFetch, LINE_ERROR, observedShapeXml, refusedFetch, STATUS_0 } from "./helpers.ts";

const code = (expected: string) => (error: unknown) => error instanceof AgentError && error.code === expected;
const tallyClient = (fake: FakeTally) => new TallyClient({ url: "http://localhost:9000", fetch: fake.fetch, timeoutMs: 200, exportTimeoutMs: 200 });

// ---- XML -------------------------------------------------------------------
test("xml: parses Tally-style documents", () => {
  const root = parseXml(
    '﻿<?xml version="1.0"?><!-- c --><ENVELOPE><Header><VERSION>1</VERSION><STATUS>1</STATUS></Header>' +
    '<BODY><DATA><COLLECTION><LEDGER NAME="A &amp; B &quot;Co&quot;" RESERVEDNAME=\'\'>' +
    '<PARENT TYPE="String">&#4; Primary</PARENT><ALTERID TYPE="Number"> 12</ALTERID>' +
    "<NOTE><![CDATA[raw <b> & text]]></NOTE><EMPTY/></LEDGER></COLLECTION></DATA></BODY></ENVELOPE>",
  );
  assert.equal(root.name, "ENVELOPE");
  assert.equal(childText(at(root, "header"), "status"), "1", "lookups ignore case");
  const ledger = at(root, "BODY", "DATA", "COLLECTION", "LEDGER")!;
  assert.equal(ledger.attrs.NAME, 'A & B "Co"');
  assert.equal(ledger.attrs.RESERVEDNAME, "");
  assert.equal(childText(ledger, "PARENT"), "Primary", "Tally's control-character reference is dropped, not fatal");
  assert.equal(childText(ledger, "ALTERID"), "12");
  assert.equal(childText(ledger, "NOTE"), "raw <b> & text");
  assert.equal(childText(ledger, "EMPTY"), null);
  assert.equal(childText(ledger, "MISSING"), null);
});

test("xml: entities, escaping and malformed input", () => {
  assert.equal(decodeEntities("&lt;a&gt; &amp; &#65;&#x42; &#0;&#4;&unknown;"), "<a> & AB &unknown;");
  assert.equal(escapeXml(`A & B <"'>\u0004`), "A &amp; B &lt;&quot;&apos;&gt;");
  assert.equal(parseXml(`<A>${escapeXml("x < y & z")}</A>`).text, "x < y & z");
  for (const bad of ["", "just text", "<A><B></A>", "<A>", "<A></A><B></B>", "<A", "<A><!-- x</A>"]) {
    assert.throws(() => parseXml(bad), code("tally_invalid_xml"), bad);
  }
});

test("xml: request generation follows the documented envelope and escapes values", () => {
  const xml = buildCollectionRequest(MASTER_COLLECTIONS.ledgers, 'A & B "Traders" <Pvt>');
  const root = parseXml(xml);
  assert.equal(childText(at(root, "HEADER"), "VERSION"), "1");
  assert.equal(childText(at(root, "HEADER"), "TALLYREQUEST"), "EXPORT");
  assert.equal(childText(at(root, "HEADER"), "TYPE"), "COLLECTION");
  assert.equal(childText(at(root, "HEADER"), "ID"), "QTC Ledgers");
  const vars = at(root, "BODY", "DESC", "STATICVARIABLES");
  assert.equal(childText(vars, "SVEXPORTFORMAT"), "$$SysName:XML");
  assert.equal(childText(vars, "SVCURRENTCOMPANY"), 'A & B "Traders" <Pvt>', "the company name survives a round trip");
  const collection = at(root, "BODY", "DESC", "TDL", "TDLMESSAGE", "COLLECTION")!;
  assert.equal(collection.attrs.NAME, "QTC Ledgers", "HEADER ID must equal the collection name");
  assert.equal(childText(collection, "TYPE"), "Ledger");
  assert.deepEqual(collection.children.filter((node) => node.name === "NATIVEMETHOD").map((node) => node.text), ["Name", "Parent", "GUID", "AlterID"]);
  // The company list is not scoped to a company.
  assert.equal(buildCollectionRequest(COMPANY_COLLECTION).includes("SVCURRENTCOMPANY"), false);
});

// ---- Error detection ---------------------------------------------------------
test("tally errors: HTTP 200 is not success", () => {
  assert.equal(readCollectionResponse(collectionXml("LEDGER", [{ name: "Cash" }])).children.length, 1);
  assert.equal(readCollectionResponse(collectionXml("LEDGER", [])).children.length, 0, "an empty collection is a valid answer");

  assert.throws(() => readCollectionResponse(""), code("tally_empty_response"));
  assert.throws(() => readCollectionResponse("   \r\n"), code("tally_empty_response"));
  assert.throws(() => readCollectionResponse("<ENVELOPE><BODY>"), code("tally_invalid_xml"));
  assert.throws(() => readCollectionResponse(STATUS_0), (error: unknown) =>
    error instanceof AgentError && error.code === "tally_request_rejected" && /DESC not found/.test(error.message));
  assert.throws(() => readCollectionResponse(LINE_ERROR), (error: unknown) =>
    error instanceof AgentError && error.code === "tally_request_rejected" && /Could not find Report 'QTC Units'/.test(error.message));
  assert.throws(() => readCollectionResponse("<RESPONSE>Unknown Request, cannot be processed</RESPONSE>"), (error: unknown) =>
    error instanceof AgentError && error.code === "tally_request_rejected" && /Unknown Request/.test(error.message));
  // STATUS 1 but an error line inside the data.
  assert.throws(() => readCollectionResponse(
    "<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION></COLLECTION><LINEERROR>Company not open</LINEERROR></DATA></BODY></ENVELOPE>"),
    code("tally_request_rejected"));
  // Failure description in the header status list.
  assert.throws(() => readCollectionResponse(
    "<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>0</STATUS><STATUS.LIST><STATUS><CODE>123</CODE><DESC>Invalid Request</DESC></STATUS></STATUS.LIST></HEADER><BODY><DATA></DATA></BODY></ENVELOPE>"),
    (error: unknown) => error instanceof AgentError && /Invalid Request/.test(error.message));
  // Well-formed but not an export result.
  assert.throws(() => readCollectionResponse("<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA></DATA></BODY></ENVELOPE>"), code("tally_unexpected_response"));
  assert.throws(() => readCollectionResponse("<HTML><BODY>proxy</BODY></HTML>"), code("tally_unexpected_response"));
});

test("tally connection failures: refused, timeout, HTTP errors", async () => {
  const refused = new TallyClient({ url: "http://localhost:9000", fetch: refusedFetch, timeoutMs: 50, exportTimeoutMs: 50 });
  await assert.rejects(refused.exportCollection(COMPANY_COLLECTION), (error: unknown) =>
    error instanceof AgentError && error.code === "tally_unreachable" && error.retryable);
  assert.deepEqual(await refused.ping(), { reachable: false, banner: null, error: "TallyPrime could not be reached" });

  const slow = new TallyClient({ url: "http://localhost:9000", fetch: hangingFetch, timeoutMs: 30, exportTimeoutMs: 30 });
  await assert.rejects(slow.exportCollection(COMPANY_COLLECTION), (error: unknown) =>
    error instanceof AgentError && error.code === "tally_timeout" && error.retryable);

  const broken = new TallyClient({ url: "http://localhost:9000", fetch: async () => new Response("oops", { status: 500 }), timeoutMs: 50 });
  await assert.rejects(broken.exportCollection(COMPANY_COLLECTION), code("tally_http_error"));

  const fake = new FakeTally();
  const ping = await tallyClient(fake).ping();
  assert.equal(ping.reachable, true);
  assert.equal(ping.banner, "TallyPrime Server is Running");
});

test("tally responses: UTF-8 and UTF-16 bodies are decoded", async () => {
  const xml = collectionXml("LEDGER", [{ name: "Café ₹ Ledger" }]);
  const utf16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([...xml].map((c) => c.charCodeAt(0))).buffer)]);
  const utf16NoBom = utf16.subarray(2);
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(xml)]);
  for (const bytes of [new TextEncoder().encode(xml), utf8Bom, utf16, utf16NoBom]) {
    assert.equal(decodeTallyBody(bytes), xml);
  }
  const client = new TallyClient({ url: "http://localhost:9000", fetch: async () => new Response(utf16, { status: 200 }), timeoutMs: 50 });
  assert.equal((await client.exportCollection(MASTER_COLLECTIONS.ledgers))[0].name, "Café ₹ Ledger");
});

// ---- Company identification ---------------------------------------------------
test("company identification: one open company is identified by GUID", async () => {
  const fake = new FakeTally();
  assert.deepEqual(await identifyCompany(tallyClient(fake)), { status: "connected", guid: COMPANY_GUID, name: "Acme Traders", error: null, problem: null });
  assert.equal(fake.requests[0].id, "QTC Open Companies");
  assert.equal(fake.requests[0].company, null);
});

test("company identification: failures become statuses, never exceptions or invented identifiers", async () => {
  const fake = new FakeTally();
  const client = tallyClient(fake);

  fake.down = true;
  const closed = await identifyCompany(client);
  assert.deepEqual([closed.status, closed.problem], ["disconnected", "tally_unreachable"]);
  fake.down = false;

  fake.companies = [];
  assert.deepEqual(await identifyCompany(client), { status: "no_company", guid: null, name: null, error: "No company is open in TallyPrime", problem: "no_company_open" });

  // Tally returns the company without a GUID: the name is NOT used as a substitute.
  fake.companies = [{ name: "Acme Traders", guid: null }];
  const noGuid = await identifyCompany(client);
  assert.equal(noGuid.status, "error");
  assert.equal(noGuid.guid, null);
  assert.match(noGuid.error!, /identifier \(GUID\)/);

  fake.companies = [{ name: "Acme Traders", guid: COMPANY_GUID }];
  fake.overrides.set("QTC Open Companies", LINE_ERROR);
  assert.equal((await identifyCompany(client)).status, "error");
  fake.overrides.set("QTC Open Companies", "");
  assert.equal((await identifyCompany(client)).status, "error");
  fake.overrides.clear();
});

test("company identification: several open companies need an explicit choice", async () => {
  const fake = new FakeTally();
  fake.companies = [{ name: "Acme Traders", guid: COMPANY_GUID }, { name: "Beta Stores", guid: "beta-guid" }];
  const client = tallyClient(fake);

  const ambiguous = await identifyCompany(client);
  assert.equal(ambiguous.status, "no_company");
  assert.equal(ambiguous.problem, "several_companies_open");
  assert.match(ambiguous.error!, /2 companies are open/);

  assert.deepEqual(await identifyCompany(client, " beta stores "), { status: "connected", guid: "beta-guid", name: "Beta Stores", error: null, problem: null });
  assert.equal((await identifyCompany(client, "Gamma")).status, "no_company");

  await assertSameCompany(client, "BETA-GUID", "Beta Stores");
  await assert.rejects(assertSameCompany(client, COMPANY_GUID, "Beta Stores"), code("tally_company_changed"));
  fake.down = true;
  await assert.rejects(assertSameCompany(client, "beta-guid", "Beta Stores"), code("tally_company_unavailable"));
});

// ---- Masters -------------------------------------------------------------------
test("master transformation: backend record shape, tax ledgers and primary groups", async () => {
  const fake = new FakeTally();
  const snapshot = await fetchMasters(tallyClient(fake), "Acme Traders");

  assert.deepEqual(snapshot.records[0], {
    master_type: "LEDGER", name: "ABC Traders", parent_group: "Sundry Debtors",
    tally_guid: "guid-ABC Traders", tally_alter_id: "123", metadata: { primary_group: "Current Assets", customer_group: true },
  });
  const byName = new Map(snapshot.records.map((record) => [record.name, record]));
  assert.equal(byName.get("Sales")!.master_type, "LEDGER");
  assert.equal(byName.get("CGST 9%")!.master_type, "TAX_LEDGER", "a ledger in a sub-group of Duties & Taxes is a tax ledger");
  assert.equal(byName.get("CGST 9%")!.metadata.primary_group, "Current Liabilities");
  assert.equal(byName.get("Round Off & Misc")!.master_type, "TAX_LEDGER", "directly under Duties & Taxes");
  assert.deepEqual(byName.get("Widget"), {
    master_type: "STOCK_ITEM", name: "Widget", parent_group: "Finished Goods", tally_guid: "guid-Widget", tally_alter_id: "12", metadata: {},
  });
  assert.equal(byName.get("Nos")!.master_type, "UNIT");
  assert.equal(byName.get("Nos")!.parent_group, null);
  assert.equal(byName.get("Main Location")!.master_type, "GODOWN");
  // Groups are used for classification only; the backend has no GROUP type.
  assert.equal(snapshot.records.some((record) => record.name === "Sundry Debtors"), false);
  for (const record of snapshot.records) {
    assert.deepEqual(Object.keys(record).sort(), ["master_type", "metadata", "name", "parent_group", "tally_alter_id", "tally_guid"]);
    assert.ok(["LEDGER", "STOCK_ITEM", "TAX_LEDGER", "UNIT", "GODOWN"].includes(record.master_type));
  }
  assert.deepEqual(snapshot.counts, { groups: 6, ledgers: 4, stock_items: 1, units: 1, godowns: 1, records: 7, tax_ledgers: 2 });
  assert.deepEqual(snapshot.warnings, []);
  assert.equal(snapshot.complete, true);
  // Every master request is scoped to the identified company.
  assert.deepEqual(fake.requests.map((request) => [request.id, request.company]), [
    ["QTC Groups", "Acme Traders"], ["QTC Ledgers", "Acme Traders"], ["QTC Stock Items", "Acme Traders"],
    ["QTC Units", "Acme Traders"], ["QTC Godowns", "Acme Traders"],
  ]);
});

test("master transformation: group cycles, duplicates and unusable names", () => {
  const cyclic = new Map<string, string | null>([["a", "B"], ["b", "A"]]);
  assert.deepEqual(resolveGroup("A", cyclic), { primary: "B", isTax: false, isCustomer: false });
  assert.deepEqual(resolveGroup(null, cyclic), { primary: null, isTax: false, isCustomer: false });

  const warnings: string[] = [];
  const master = (name: string) => ({ name, parent: null, guid: "g", alterId: "1" });
  const records = transformMasters({
    groups: [], ledgers: [master("Cash"), master("Cash")], stockItems: [master("Cash")], units: [], godowns: [],
  }, warnings);
  assert.deepEqual(records.map((record) => `${record.master_type}:${record.name}`), ["LEDGER:Cash", "STOCK_ITEM:Cash"],
    "the same name may exist once per master type");
  assert.deepEqual(warnings, ["1 duplicate master names were ignored"]);
});

test("pull masters: empty, partial and failed Tally responses are handled safely", async () => {
  const fake = new FakeTally();
  const client = tallyClient(fake);

  // An optional master type is rejected by Tally: the rest is returned, marked incomplete.
  fake.overrides.set("QTC Units", LINE_ERROR);
  const partial = await fetchMasters(client, "Acme Traders");
  assert.equal(partial.complete, false);
  assert.equal(partial.counts.units, 0);
  assert.equal(partial.counts.ledgers, 4);
  assert.match(partial.warnings[0], /units could not be retrieved/);
  fake.overrides.clear();

  // Ledgers come back without GUIDs: usable, but not a validated complete snapshot.
  fake.ledgers = fake.ledgers.map((ledger) => ({ ...ledger, guid: null }));
  const noGuids = await fetchMasters(client, "Acme Traders");
  assert.equal(noGuids.complete, false);
  assert.equal(noGuids.records.find((record) => record.name === "Sales")!.tally_guid, null);
  fake.ledgers = new FakeTally().ledgers;

  // Objects without names are skipped and reported.
  fake.stockItems = [{ name: "" }, { name: "Widget" }];
  const unnamed = await fetchMasters(client, "Acme Traders");
  assert.equal(unnamed.counts.stock_items, 1);
  assert.equal(unnamed.complete, false);
  fake.stockItems = new FakeTally().stockItems;

  // Required master types: an empty or failed answer fails the whole pull.
  fake.ledgers = [];
  await assert.rejects(fetchMasters(client, "Acme Traders"), code("tally_incomplete_data"));
  fake.ledgers = new FakeTally().ledgers;
  fake.overrides.set("QTC Groups", STATUS_0);
  await assert.rejects(fetchMasters(client, "Acme Traders"), code("tally_request_rejected"));
  fake.overrides.set("QTC Groups", "<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION><GROUP NAME=");
  await assert.rejects(fetchMasters(client, "Acme Traders"), code("tally_invalid_xml"));
  fake.overrides.clear();

  // Losing the connection half-way is a failure, not a partial success.
  let calls = 0;
  const dropping = new TallyClient({
    url: "http://localhost:9000", timeoutMs: 100, exportTimeoutMs: 100,
    fetch: async (url, init) => { calls += 1; return calls > 2 ? refusedFetch(url) : fake.fetch(url, init); },
  });
  await assert.rejects(fetchMasters(dropping, "Acme Traders"), code("tally_unreachable"));
});

// ---- Shape observed on a real TallyPrime (invented values) ---------------------
test("observed TallyPrime layout: indented answers with CMPINFO and collection attributes are read correctly", async () => {
  const fake = new FakeTally();
  fake.overrides.set("QTC Open Companies", observedShapeXml("COMPANY", [{ name: "Example_Traders", guid: COMPANY_GUID }], ""));
  fake.overrides.set("QTC Groups", observedShapeXml("GROUP", [
    { name: "Current Assets", parent: "" }, { name: "Cash-in-Hand", parent: "Current Assets" },
    { name: "Current Liabilities", parent: "" }, { name: "Duties & Taxes", parent: "Current Liabilities" },
  ], ' ISMSTDEPTYPE="Yes" MSTDEPTYPE="4"'));
  fake.overrides.set("QTC Ledgers", observedShapeXml("LEDGER", [
    { name: "Cash", parent: "Cash-in-Hand", alterId: "32" }, { name: "Profit & Loss A/c", parent: "" }, { name: "Output Tax", parent: "Duties & Taxes" },
  ]));
  fake.overrides.set("QTC Stock Items", observedShapeXml("STOCKITEM", [{ name: "Sample Item", parent: "" }], ' ISMSTDEPTYPE="Yes" MSTDEPTYPE="512"'));
  fake.overrides.set("QTC Units", observedShapeXml("UNIT", [], ' ISMSTDEPTYPE="Yes" MSTDEPTYPE="4096"'));
  fake.overrides.set("QTC Godowns", observedShapeXml("GODOWN", [{ name: "Main Location", parent: "" }], ' ISMSTDEPTYPE="Yes" MSTDEPTYPE="64"'));
  const client = tallyClient(fake);

  // The CMPINFO block also contains <COMPANY>, <GROUP>, <LEDGER> elements: they must not be mistaken for objects.
  assert.deepEqual(await identifyCompany(client), { status: "connected", guid: COMPANY_GUID, name: "Example_Traders", error: null, problem: null });

  const snapshot = await fetchMasters(client, "Example_Traders");
  assert.deepEqual(snapshot.counts, { groups: 4, ledgers: 3, stock_items: 1, units: 0, godowns: 1, records: 5, tax_ledgers: 1 });
  assert.deepEqual(snapshot.warnings, []);
  assert.equal(snapshot.complete, true, "an empty unit collection is a valid answer, not a failure");
  assert.deepEqual(snapshot.records[0], {
    master_type: "LEDGER", name: "Cash", parent_group: "Cash-in-Hand",
    tally_guid: `${COMPANY_GUID}-00000001`, tally_alter_id: "32", metadata: { primary_group: "Current Assets" },
  });
  const byName = new Map(snapshot.records.map((record) => [record.name, record]));
  assert.equal(byName.get("Profit & Loss A/c")!.parent_group, null, '"&#4; Primary" means top level');
  assert.equal(byName.get("Sample Item")!.parent_group, null);
  assert.equal(byName.get("Output Tax")!.master_type, "TAX_LEDGER");
  assert.equal(byName.get("Main Location")!.master_type, "GODOWN");
});

test("observed TallyPrime behaviour: when Tally stops answering, the company check gives up after the short timeout", async () => {
  // Seen on a real TallyPrime: while it shows an error window its HTTP server does not answer at all.
  const stuck = new TallyClient({ url: "http://localhost:9000", fetch: hangingFetch, timeoutMs: 40, exportTimeoutMs: 60_000 });
  const started = Date.now();
  const identity = await identifyCompany(stuck);
  assert.ok(Date.now() - started < 5_000, "must not wait for the long export timeout");
  assert.equal(identity.status, "disconnected");
  assert.equal(identity.problem, "tally_not_answering");
  assert.match(identity.error!, /did not respond within 1 seconds; it may be busy or waiting for a dialog to be closed/);
});
