import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as xlsx from "@e965/xlsx";
import { readSipWorkbook, sipHeaders } from "../public/sip-import.js";
import { validateSipAccountInput } from "../src/lib/ymcsClient.js";

const site = { siteId: "123", name: "6787_מ.מ.נאות חובב", parentName: "Nimbus" };
const row = ["NIMBUSIP/Nimbus/" + site.name, 3158, "003158", " ", "", "6787.nimbusip.com", 5060, "", "", 0];

function parse(rows, type = "xlsx", password = "fallback", limit = 100) {
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(rows), "SIP");
  return readSipWorkbook(xlsx, xlsx.write(book, { type: "array", bookType: type }), site, password, limit);
}

test("downloadable template imports only the filled SIP rows", () => {
  const bytes = readFileSync(new URL("../public/sip-accounts-template.xlsx", import.meta.url));
  assert.throws(() => readSipWorkbook(xlsx, bytes, site, "test", 100), /No SIP accounts/);
  const book = xlsx.read(bytes);
  const sheet = book.Sheets.SIP;
  assert.deepEqual(xlsx.utils.sheet_to_json(sheet, { header: 1, blankrows: false })[0], sipHeaders);
  xlsx.utils.sheet_add_aoa(sheet, [["001", "001", "", "", "example.org"]], { origin: "B3" });
  const filled = xlsx.write(book, { type: "array", bookType: "xlsx" });
  assert.deepEqual(readSipWorkbook(xlsx, filled, site, "test", 100).map(a => a.username), ["001"]);
});

for (const type of ["xls", "xlsx"]) {
  test(type + " accepts the YMCS layout, preserves order and text extensions", () => {
    const headers = sipHeaders.map(name => name.replaceAll(" ", "   "));
    const result = parse([headers, row, [], ["", "002", "002", "Office", "Desk", "host", "", "host2", 5061, 0, "", "", "", "", "remark"]], type);
    assert.deepEqual(result.map(a => a.username), ["003158", "002"]);
    assert.equal(result[0].registerName, "3158");
    assert.equal(result[0].siteId, "123");
    assert.equal(result[0].password, "fallback");
    assert.equal(result[1].remark, "remark");
    assert.deepEqual(validateSipAccountInput(result[1]).sipServer2, { host: "host2", port: 5061 });
  });
}

test("accepts per-account passwords and rejects incomplete or mismatched sheets", () => {
  assert.equal(parse([["Password", ...sipHeaders], ["individual", ...row]])[0].password, "individual");
  assert.throws(() => parse([sipHeaders, row], "xlsx", ""), /password/);
  assert.throws(() => parse([sipHeaders, row, ["different", ...row.slice(1)]]), /row 3.*Site/);
  assert.throws(() => parse([sipHeaders, [...row.slice(0, 9), 1]]), /proxy/);
  assert.throws(() => parse([sipHeaders, row, row], "xls", "test", 1), /up to 1/);
});
