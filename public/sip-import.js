export const sipHeaders = [
  "Site", "Register Name", "User Name", "Label", "Display Name",
  "Server Address 1", "Port 1", "Server Address 2", "Port 2",
  "Enable Outbound Proxy", "Outbound Proxy Server 1", "Outbound Proxy Server Port 1",
  "Outbound Proxy Server 2", "Outbound Proxy Server Port 2", "Describe"
];

const normalize = value => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export function readSipWorkbook(xlsx, bytes, site, fallbackPassword, limit) {
  const book = xlsx.read(bytes, { sheets: 0, cellHTML: false });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet?.["!ref"]) throw new Error("The first worksheet is empty.");
  const range = xlsx.utils.decode_range(sheet["!ref"]);
  if (range.e.c > 255 || range.e.r > 10000) throw new Error("Use the SIP template and remove unused rows and columns.");
  const rows = xlsx.utils.sheet_to_json(sheet, { header: 1, raw: false, blankrows: true });
  const header = rows.findIndex(row => row.some(normalize));
  if (header < 0) throw new Error("The first worksheet is empty.");
  const columns = rows[header].map(normalize);
  for (const name of ["Register Name", "User Name", "Server Address 1"]) {
    if (!columns.includes(normalize(name))) throw new Error("Missing column: " + name);
  }

  const accounts = [];
  rows.slice(header + 1).forEach((row, i) => {
    if (!row.some(normalize)) return;
    const get = name => String(row[columns.indexOf(normalize(name))] ?? "").trim();
    const fail = message => { throw new Error("Excel row " + (range.s.r + header + i + 2) + ": " + message); };
    if (accounts.length >= limit) fail("Import up to " + limit + " accounts at a time.");
    const path = get("Site").split("/").map(normalize).filter(Boolean);
    if (path.length && get("Site") !== site.siteId &&
        (path.at(-1) !== normalize(site.name) ||
        (path.length > 1 && site.parentName && path.at(-2) !== normalize(site.parentName)))) {
      fail("Site does not match the selected batch site.");
    }
    if (!["", "0", "false", "no", "disabled"].includes(normalize(get("Enable Outbound Proxy"))) ||
        sipHeaders.slice(10, 14).some(get)) {
      fail("The SIP API integration does not support outbound proxy settings.");
    }
    const password = get("Password") || fallbackPassword.trim();
    if (!password) fail("Enter a SIP password or add a Password column.");
    if (!get("Register Name") || !get("User Name") || !get("Server Address 1")) {
      fail("Register Name, User Name and Server Address 1 are required.");
    }
    accounts.push({
      siteId: site.siteId, registerName: get("Register Name"), username: get("User Name"),
      label: get("Label"), displayName: get("Display Name"), remark: get("Describe"), password,
      sipServer1: { host: get("Server Address 1"), port: get("Port 1") },
      sipServer2: { host: get("Server Address 2"), port: get("Port 2") }
    });
  });
  if (!accounts.length) throw new Error("No SIP accounts found in the first worksheet.");
  return accounts;
}
