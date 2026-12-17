// Everything this agent assumes about TallyPrime's XML/HTTP interface lives in
// this file, with its verification status, so there is exactly one place to
// correct when another TallyPrime behaves differently.
//
// Status as of 2026-12-10. "Observed" means: seen on ONE TallyPrime
// installation (one company open, default port 9000, release not recorded)
// with `node src/cli.ts probe --raw`. Other releases, licences and company
// configurations may differ; nothing below is a guarantee for all of them.
// The agent checks every response at run time, so a wrong assumption produces
// an error or a "no company" status, never invented data.
//
// A. FROM TALLY'S PUBLISHED DOCUMENTATION, AND OBSERVED
//   * Request: ENVELOPE > HEADER (VERSION 1, TALLYREQUEST EXPORT, TYPE
//     COLLECTION, ID <collection name>) and BODY > DESC > STATICVARIABLES +
//     TDL > TDLMESSAGE > <COLLECTION NAME="..." ISINITIALIZE="Yes"> with
//     <TYPE> and <NATIVEMETHOD> children. HEADER ID equals the collection NAME.
//   * <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT> and
//     <SVCURRENTCOMPANY>company name</SVCURRENTCOMPANY>.
//   * Response: ENVELOPE > HEADER (VERSION 1, STATUS 1) and BODY > DATA >
//     COLLECTION with one element per object (GROUP, LEDGER, STOCKITEM, ...),
//     the name in a NAME attribute, values in child elements with a TYPE
//     attribute.
//
// B. OBSERVED ONLY (not in the documentation that could be read)
//   * A plain GET answers HTTP 200 with
//     <RESPONSE>TallyPrime Server is Running</RESPONSE>.
//   * A UTF-8 request with "Content-Type: text/xml; charset=utf-8" is accepted.
//     The answer is UTF-8 without a byte-order mark, gzip-compressed
//     (Content-Encoding: gzip), with the extra headers RESPSTATUS: 1 and
//     UNICODE: No. The body is indented, and BODY > DESC holds a CMPINFO block
//     of counters before DATA.
//   * Object type "Company" (no SVCURRENTCOMPANY) returned the open company as
//       <COMPANY NAME="..." RESERVEDNAME=""><NAME TYPE="String">...</NAME>
//       <GUID TYPE="String">...</GUID></COMPANY>
//     The company GUID had the textual UUID form (8-4-4-4-12 lower-case hex).
//     The backend treats it as an opaque string and compares it without
//     regard to case; the agent does not depend on the format either.
//   * Object types "Group", "Ledger", "StockItem" and "Godown" returned GUID,
//     PARENT, ALTERID and LANGUAGENAME.LIST for every object. Master GUIDs
//     were the company GUID followed by "-" and 8 hex digits. ALTERID is a
//     number with a leading space. A top-level PARENT is "&#4; Primary" (a
//     control-character reference that strict XML parsers reject) or empty.
//     Predefined groups carry their original name in RESERVEDNAME.
//   * Object type "Unit" was accepted (STATUS 1) but the company had no units,
//     so the collection was empty: <COLLECTION ...>   </COLLECTION>.
//   * An export that names an object type TallyPrime does not know did NOT
//     return an error document. TallyPrime opened an "Error" window on the
//     computer and stopped answering HTTP (including the plain GET) until
//     someone closed it. Consequence: never add or change a TYPE or method
//     here without trying it on a test company first, with a person at the
//     screen.
//
// C. NOT YET VERIFIED ON A REAL TALLYPRIME
//   * The elements and fields of UNIT objects (none existed to look at).
//   * Tax ledgers: the tested company had no ledger under "Duties & Taxes".
//   * More than one company open: whether "Company" lists all of them and
//     whether SVCURRENTCOMPANY then selects reliably.
//   * No company open: what the "Company" collection returns.
//   * SVCURRENTCOMPANY naming a company that is not open (error document,
//     error window, or data from the active company). The agent re-reads the
//     company GUID before and after every pull because of this.
//   * The failure documents (HEADER STATUS 0, LINEERROR, bare RESPONSE):
//     handled as documented by Tally, never produced by the tested instance.
//   * Names with non-ASCII characters (the response says UNICODE: No).
//     UTF-16 answers are decoded if they occur, but none was seen.
//   * Large companies (thousands of masters): size and duration of exports.
//   * A way to read the TallyPrime release (not sent in the heartbeat).
//   * TallyPrime while a user is working in it (voucher entry, dialogs open).
//
// D. DEPENDS ON THE TALLYPRIME RELEASE OR THE COMPANY'S CONFIGURATION
//   * Whether the HTTP server is enabled, and its port (9000 is the default).
//   * Godowns/locations, units and stock items exist only where the inventory
//     features are in use; an empty collection is normal there.
//   * Master GUIDs are not required to start with the company GUID: masters
//     in imported, migrated or split company data may carry other prefixes.
//     The agent therefore does not use the prefix for validation.
//   * Group names: tax ledgers are recognised by the group name
//     "Duties & Taxes". A company that has renamed that group is not handled
//     (RESERVEDNAME may keep the original name; this is not used yet).
//   * Tally.ERP 9 and other pre-TallyPrime releases are not targeted.
//
// E. BALANCES AND WRITING (added 2026-12-11 for the classic QuickApp contract)
//   Written against a simulated TallyPrime. Section G lists the parts that
//   have since run on a real one; the rest is still unverified.
//   * Balances: the methods "ClosingBalance" on Ledger and on StockItem.
//     Assumed from Tally's documentation: a ledger's value is a signed amount
//     where a DEBIT balance is NEGATIVE (the convention Tally uses for
//     OPENINGBALANCE and voucher amounts); a stock item's value is a quantity
//     followed by its unit (" 10 Nos"). They are requested in collections of
//     their own (BALANCE_COLLECTIONS), so a TallyPrime that rejects them still
//     delivers the masters, without balances and with a warning.
//   * Import request (import.ts): ENVELOPE > HEADER > TALLYREQUEST "Import
//     Data", BODY > IMPORTDATA > REQUESTDESC (REPORTNAME "All Masters" or
//     "Vouchers", STATICVARIABLES > SVCURRENTCOMPANY) and REQUESTDATA >
//     TALLYMESSAGE. This is the format in Tally's integration documentation.
//   * Import response: <RESPONSE> with CREATED, ALTERED, DELETED, LASTVCHID,
//     LASTMID, COMBINED, IGNORED, ERRORS, CANCELLED, EXCEPTIONS and, on
//     failure, LINEERROR ("Ledger 'X' does not exist!", "Stock Group 'X' does
//     not exist!"). OBSERVED: these are the answers a TallyPrime gave an
//     earlier connector, as stored by QuickApp.
//   * Masters: <LEDGER NAME ACTION> with NAME, PARENT (documented), and
//     ADDRESS.LIST, LEDGERPHONE, LEDSTATENAME, PARTYGSTIN (the long-standing
//     element names; newer TallyPrime releases keep mailing and GST details
//     in their own lists and may ignore these). <STOCKITEM> with NAME, PARENT,
//     BASEUNITS. A top-level stock item is sent WITHOUT a PARENT: the earlier
//     connector sent "Primary" and TallyPrime answered that this stock group
//     does not exist. HSN code, GST rate and SKU are not sent.
//   * Vouchers: <VOUCHER REMOTEID VCHTYPE ACTION OBJVIEW>. A debit is a
//     negative AMOUNT with ISDEEMEDPOSITIVE "Yes". Sales with items use the
//     invoice view (LEDGERENTRIES.LIST + ALLINVENTORYENTRIES.LIST with an
//     ACCOUNTINGALLOCATIONS.LIST per item); sales without items and receipts
//     use ALLLEDGERENTRIES.LIST. REMOTEID is meant to let TallyPrime recognise
//     a voucher that is sent twice; whether this release does so is unverified,
//     so a voucher whose answer was lost is never re-sent automatically.
//   * Voucher types are assumed to be named "Sales" and "Receipt". A company
//     that numbers vouchers automatically ignores the number that is sent.
//
// F. UNITS, THE SALES LEDGER AND EDUCATIONAL MODE (added 2026-12-11)
//   * OBSERVED on a real TallyPrime (running in Educational
//     mode): LEDGER imports under "Sundry Debtors" were stored; a STOCKITEM
//     naming a unit that is not there is answered "Unit 'kg' does not exist!";
//     a Sales voucher naming a missing ledger is answered "Ledger 'Sales' does
//     not exist!"; a Receipt voucher dated the 14th to 16th of a month, with
//     all its ledgers present, is answered "Voucher date is missing for:
//     'Receipt' voucher <number>. Verify the data, resolve errors (if any) and
//     retry Split." The ledger check comes before the date check.
//   * ASSUMED, from Tally's help pages and not from a test: that last answer is
//     Educational mode, which takes vouchers only on the 1st, 2nd and last day
//     of a month (an older help page says the 31st only, for the last day).
//     import.ts therefore sends such a voucher again on the nearest of the 2nd
//     and the last day, then on the other one, and writes the voucher's own
//     date into the narration. A licensed TallyPrime never gives that answer,
//     so its vouchers keep their dates.
//   * NOT YET VERIFIED ON A REAL TALLYPRIME: <UNIT NAME ACTION="Create"> with
//     NAME and ISSIMPLEUNIT "Yes" (Tally's documented shape of a simple unit;
//     no decimal places or formal name are sent); a ledger under the reserved
//     group "Sales Accounts"; the fields of exported UNIT objects (section C),
//     which decide whether an existing unit is recognised. An unrecognised
//     unit is sent again, which stores nothing new.
//     (Section G: these three were seen working on 2026-12-11.)
//
// G. FIRST RUN OF SECTIONS E AND F ON A REAL TALLYPRIME (2026-12-11)
//   ONE installation, in Educational mode, default sync scope. OBSERVED:
//   * The UNIT import of section F created two units, and later jobs found
//     them again through the Unit collection (by "Name").
//   * A Sales voucher refused for its missing ledger led to that ledger being
//     created under "Sales Accounts"; the voucher was then stored.
//   * 29 Sales vouchers without items and 21 Receipt vouchers
//     (ALLLEDGERENTRIES.LIST) were stored. 45 of them were refused on their
//     own date and stored on the 2nd (44) or the last day (1) of their month.
//   * TallyPrime's own import log counted these vouchers as altered, not
//     created; the same vouchers had been refused in imports earlier that
//     day. readImportResponse counts created and altered alike as stored.
//   * Ledger "ClosingBalance" read back afterwards gave exactly the totals of
//     those vouchers, with the sign convention assumed in section E.
//   STILL NOT TRIED ON A REAL TALLYPRIME: a licensed TallyPrime; the STOCKITEM
//   import and Sales vouchers with item lines ("full" scope); stock-item
//   balances; whether REMOTEID stops a voucher being stored twice.
//
// H. LEDGER DETAILS (2026-12-15, the same installation as section G)
//   OBSERVED:
//   * The ledger screen shows two dated sections, LEDMAILINGDETAILS.LIST
//     (ADDRESS.LIST, APPLICABLEFROM, PINCODE, MAILINGNAME, STATE, CITY,
//     COUNTRY) and LEDGSTREGDETAILS.LIST (APPLICABLEFROM, GSTREGISTRATIONTYPE,
//     STATE, GSTIN, ...). A ledger filled in by hand has one entry in each,
//     applying from the day the books begin.
//   * The direct elements of section E do not reach that screen: ADDRESS.LIST
//     was answered with ALTERED 1 and dropped, PARTYGSTIN was kept apart with
//     an empty GST section. LEDGERPHONE is kept.
//   * LEDMAILINGDETAILS.LIST in an import (ACTION "Alter") is stored and fills
//     the direct elements too; sending the same entry again does not add one.
//   * The section that is sent replaces the entry: a field left out of it is
//     erased. A ledger sent without the section keeps it.
//   * <FETCH> with "LedMailingDetails.*" and "LedGSTRegDetails.*" exports the
//     sections; a FILTER on $Name selects one ledger, whatever its letter case.
//   * Company methods "StartingFrom" and "BooksFrom" (YYYYMMDD).
//   * LEDGSTREGDETAILS.LIST (GSTREGISTRATIONTYPE "Regular", GSTIN) and
//     LEDGERCONTACT in an import are stored and read back the same; sending the
//     GST section again does not add an entry.
//   * Kannada and Hindi text comes back unchanged.
//   * 121 ledgers were altered this way in one run: every field that was sent
//     read back the same, and no balance and no other ledger changed.
//   NOT TRIED: EMAIL and INCOMETAXNUMBER (QuickApp had no such values); a
//   section with more than one dated entry; the spelling of states with "&";
//   renaming (<LEDGER NAME="old" ACTION="Alter"> with the new name in NAME,
//   Tally's documented form). After each ledger import the agent reads the
//   ledger back: a detail that is missing is reported, and a rename that did
//   not happen fails the job.
//
// I. STOCK ITEM DETAILS (added 2026-12-16)
//   Written from Tally's published samples and field lists. 36 new items
//   were sent to one real TallyPrime on 2026-12-17; 35 were kept as sent: a
//   stock group, BASEUNITS, the alias, GSTAPPLICABLE, GSTDETAILS.LIST and
//   STANDARDPRICELIST.LIST. For some new items the answer said ALTERED 1, CREATED 0.
//   One item was refused every time with EXCEPTIONS 1, ERRORS 0 and no reason,
//   while its neighbours with the same fields went in; nothing was stored.
//   TallyPrime lists such records under Import (Alt+O) > Exceptions. The whole FETCH list of STOCK_ITEM_DETAILS_COLLECTION
//   was accepted. Later that day an existing item took an HSN code
//   (HSNDETAILS.LIST), a description and the type of supply, and kept its group,
//   alias, GST rate and price. NOT YET SEEN on a real TallyPrime: renaming an
//   item, a changed price, a second unit, part number, cost, a unit's formal
//   name, and a ledger under "Sundry Creditors".
//   * STOCKITEM: ADDITIONALUNITS with DENOMINATOR and CONVERSION (1 alternate
//     unit = CONVERSION base units), DESCRIPTION, MAILINGNAME.LIST (shown as
//     "Part No."), LANGUAGENAME.LIST (the name, then the aliases),
//     GSTAPPLICABLE ("&#4; Applicable"), GSTTYPEOFSUPPLY ("Goods"/"Services").
//   * Dated sections: HSNDETAILS.LIST (APPLICABLEFROM, HSNCODE,
//     SRCOFHSNDETAILS), GSTDETAILS.LIST (APPLICABLEFROM, TAXABILITY,
//     SRCOFGSTDETAILS, STATEWISEDETAILS.LIST > RATEDETAILS.LIST with one entry
//     each for CGST, SGST/UTGST and IGST), STANDARDPRICELIST.LIST and
//     STANDARDCOSTLIST.LIST (DATE, RATE as "333.33/kg").
//   * UNIT with ORIGINALNAME (the formal name).
//   * Ledgers under "Sundry Creditors" (the shape is that of section H).
//   Not sent, because their form or effect is not known well enough: credit
//   limit and credit period of a party, its bank details, a second phone
//   number, reorder quantity, and stock quantities.
//   Every item is read back after it was written; what TallyPrime did not keep
//   is reported (fields_not_kept).
import { escapeXml } from "./xml.ts";

export interface CollectionSpec {
  /** Collection name; also the request HEADER ID. */
  id: string;
  /** TDL object type. */
  type: string;
  /** Methods to export for each object. */
  methods: readonly string[];
  /** Methods named through FETCH instead, which also exports the entries of a section ("LedMailingDetails.*"). */
  fetch?: readonly string[];
  /** TDL condition an object must meet to be exported. */
  filter?: string;
  /** Expected response element name (used only for a sanity warning). */
  element: string;
}

export const COMPANY_COLLECTION: CollectionSpec = {
  id: "QTC Open Companies",
  type: "Company",            // observed (section B)
  methods: ["Name", "GUID"],  // observed (section B)
  element: "COMPANY",
};

export const MASTER_COLLECTIONS = {
  groups: { id: "QTC Groups", type: "Group", methods: ["Name", "Parent", "GUID", "AlterID"], element: "GROUP" },
  ledgers: { id: "QTC Ledgers", type: "Ledger", methods: ["Name", "Parent", "GUID", "AlterID"], element: "LEDGER" },
  stockItems: { id: "QTC Stock Items", type: "StockItem", methods: ["Name", "Parent", "GUID", "AlterID"], element: "STOCKITEM" },
  units: { id: "QTC Units", type: "Unit", methods: ["Name", "GUID", "AlterID"], element: "UNIT" },                    // type accepted; found by "Name" on one real TallyPrime (section G)
  godowns: { id: "QTC Godowns", type: "Godown", methods: ["Name", "Parent", "GUID", "AlterID"], element: "GODOWN" }, // observed (section B)
} as const satisfies Record<string, CollectionSpec>;

/** Closing balances. Ledger balances were read correctly on one real TallyPrime (section G); stock-item balances are unverified. */
export const BALANCE_COLLECTIONS = {
  ledgers: { id: "QTC Ledger Balances", type: "Ledger", methods: ["Name", "ClosingBalance"], element: "LEDGER" },
  stockItems: { id: "QTC Stock Balances", type: "StockItem", methods: ["Name", "ClosingBalance"], element: "STOCKITEM" },
} as const satisfies Record<string, CollectionSpec>;

/** Address, GST and contact details of a ledger (section H). Filter for one ledger: oneLedgerCollection. */
export const LEDGER_DETAILS_COLLECTION: CollectionSpec = {
  id: "QTC Ledger Details", type: "Ledger", methods: [], element: "LEDGER",
  fetch: [
    "Name", "Parent", "Address", "LedStateName", "CountryOfResidence", "PinCode", "LedgerPhone", "LedgerMobile", "LedgerContact",
    "Email", "IncomeTaxNumber", "PartyGSTIN", "GSTRegistrationType", "LedMailingDetails.*", "LedGSTRegDetails.*", "ContactDetails.*",
  ],
};

/** The same for one ledger. TDL text cannot contain a double quote: such a name is looked up among all ledgers. */
export function oneLedgerCollection(name: string): CollectionSpec {
  return name.includes('"') ? LEDGER_DETAILS_COLLECTION
    : { ...LEDGER_DETAILS_COLLECTION, id: "QTC One Ledger", filter: `$Name = "${name.trim()}"` };
}

/** Everything the connector writes on a stock item (section I). */
export const STOCK_ITEM_DETAILS_COLLECTION: CollectionSpec = {
  id: "QTC Stock Item Details", type: "StockItem", methods: [], element: "STOCKITEM",
  fetch: [
    "Name", "Parent", "BaseUnits", "AdditionalUnits", "Denominator", "Conversion", "Description", "GSTApplicable", "GSTTypeOfSupply",
    "LanguageName.*", "MailingName.*", "HSNDetails.*", "GSTDetails.*", "StandardPriceList.*", "StandardCostList.*",
  ],
};

/** The same for one item, under the same rule for names with a double quote as oneLedgerCollection. */
export function oneStockItemCollection(name: string): CollectionSpec {
  return name.includes('"') ? STOCK_ITEM_DETAILS_COLLECTION
    : { ...STOCK_ITEM_DETAILS_COLLECTION, id: "QTC One Stock Item", filter: `$Name = "${name.trim()}"` };
}

export const COMPANY_DATES_COLLECTION: CollectionSpec = {
  id: "QTC Company Dates", type: "Company", methods: ["Name", "StartingFrom", "BooksFrom"], element: "COMPANY",
};

/** Tally's reserved group for tax ledgers. Ledgers anywhere under it are tax ledgers. Not yet exercised on real data (section C). */
export const TAX_PRIMARY_GROUP = "Duties & Taxes";

/** Builds an "export collection" request. `company` scopes it to one open company. */
export function buildCollectionRequest(spec: CollectionSpec, company?: string | null): string {
  const methods = spec.methods.map((method) => `<NATIVEMETHOD>${escapeXml(method)}</NATIVEMETHOD>`).join("");
  const fetched = spec.fetch?.length ? `<FETCH>${spec.fetch.map(escapeXml).join(", ")}</FETCH>` : "";
  const filterName = `${spec.id.replace(/[^A-Za-z0-9]/g, "")}Filter`;
  const filter = spec.filter ? `<FILTER>${filterName}</FILTER>` : "";
  const formula = spec.filter ? `<SYSTEM TYPE="Formulae" NAME="${filterName}">${escapeXml(spec.filter)}</SYSTEM>` : "";
  const scope = company ? `<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>` : "";
  return (
    "<ENVELOPE>" +
      "<HEADER>" +
        "<VERSION>1</VERSION>" +
        "<TALLYREQUEST>EXPORT</TALLYREQUEST>" +
        "<TYPE>COLLECTION</TYPE>" +
        `<ID>${escapeXml(spec.id)}</ID>` +
      "</HEADER>" +
      "<BODY><DESC>" +
        `<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${scope}</STATICVARIABLES>` +
        "<TDL><TDLMESSAGE>" +
          `<COLLECTION NAME="${escapeXml(spec.id)}" ISINITIALIZE="Yes">` +
            `<TYPE>${escapeXml(spec.type)}</TYPE>${methods}${fetched}${filter}` +
          "</COLLECTION>" + formula +
        "</TDLMESSAGE></TDL>" +
      "</DESC></BODY>" +
    "</ENVELOPE>"
  );
}
