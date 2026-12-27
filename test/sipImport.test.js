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

test("single-sheet template requires replacing the example password and imports the edited row", () => {
  const bytes = readFileSync(new URL("../public/sip-accounts-template.xlsx", import.meta.url));
  assert.throws(() => readSipWorkbook(xlsx, bytes, site, "test", 100), /example password/);
  const book = xlsx.read(bytes);
  assert.deepEqual(book.SheetNames, ["SIP"]);
  const sheet = book.Sheets.SIP;
  const notes = sheet.A1.v.split("\n\n");
  assert.equal(notes[0], "Note:");
  assert.deepEqual(notes.slice(1).map(line => line.slice(0, 2)), ["1.", "2.", "3.", "4.", "5."]);
  assert.deepEqual(xlsx.utils.sheet_to_json(sheet, { header: 1, blankrows: false })[1], [
    "Site", "*Register Name", "*User Name", "*Password", "Label", "Display Name",
    "*Server Address 1", "*Port 1", ...sipHeaders.slice(7)
  ]);
  assert.equal(sheet.D3.v, "ChangeMe!123");
  xlsx.utils.sheet_add_aoa(sheet, [[site.name, "001", "001", "edited-password", "Desk", "Office", "example.org", 5070]], { origin: "A3" });
  const filled = xlsx.write(book, { type: "array", bookType: "xlsx" });
  const accounts = readSipWorkbook(xlsx, filled, site, "test", 100);
  assert.deepEqual(accounts.map(a => a.username), ["001"]);
  assert.equal(accounts[0].password, "edited-password");
  assert.equal(accounts[0].label, "Desk");
  assert.equal(accounts[0].displayName, "Office");
  assert.deepEqual(accounts[0].sipServer1, { host: "example.org", port: "5070" });
});

for (const type of ["xls", "xlsx"]) {
  test(type + " skips instruction rows and checks ports in starred templates", () => {
    const rows = [["Note"], ["Fill in the required fields"], ["*Register Name", "*User Name", "*Password", "*Server Address 1", "*Port 1", "Server Address 2", "Port 2"]];
    const account = ["001", "001", "test", "example.org"];
    assert.throws(() => parse([...rows, account], type), /row 4.*Port 1/);
    assert.throws(() => parse([...rows, [...account, 5060, "backup"]], type), /row 4.*Port 2/);
    assert.equal(parse([...rows, [...account, 5060]], type)[0].username, "001");
  });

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
