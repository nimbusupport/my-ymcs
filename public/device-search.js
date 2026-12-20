function canonicalize(value) {
  return String(value ?? "").trim().toUpperCase();
}

export function filterDeviceSearch(items, query) {
  const needle = canonicalize(query);
  if (!needle) return items;

  const macNeedle = /^[0-9A-F][0-9A-F:.-]{3,16}$/.test(needle)
    ? needle.replace(/[:.-]/g, "")
    : "";
  return items.filter((item) => (macNeedle && macNeedle.length >= 4
    && canonicalize(item.mac).replace(/[:.-]/g, "").includes(macNeedle)) || [
    item.id,
    item.name,
    item.mac,
    item.sn,
    item.wanIp,
    item.lanIp,
    item.description,
    item.siteId,
    item.siteName,
    item.siteParentId,
    item.siteParentName,
    item.sitePath,
    item.accountStatus,
    item.model,
    item.searchServerLabel
  ].some((value) => canonicalize(value).includes(needle)));
}


// Build once per inventory refresh so typing only checks normalized strings.
export function createInventorySearch(items) {
  const rows = items.map((item) => ({
    item,
    site: [item.siteName, item.siteParentName, item.sitePath].map(canonicalize).join("\n"),
    device: [item.name, item.mac, item.wanIp, item.lanIp, item.description].map(canonicalize).join("\n"),
    mac: canonicalize(item.mac).replace(/[:.\s-]/g, "")
  }));

  let lastSite = "";
  let scoped = rows;
  return (siteQuery, deviceQuery) => {
    const site = canonicalize(siteQuery);
    if (site !== lastSite) {
      scoped = site ? rows.filter((row) => row.site.includes(site)) : rows;
      lastSite = site;
    }
    const device = canonicalize(deviceQuery);
    if (!site && !device) return items;
    const mac = device.replace(/[:.\s-]/g, "");
    const matchMac = /^[A-F0-9]{4,12}$/.test(mac) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(device);
    const matches = [];
    for (const row of scoped) {
      if (!device || row.device.includes(device) || (matchMac && row.mac.includes(mac))) {
        matches.push(row.item);
      }
    }
    return matches;
  };
}
