import {readFile} from "node:fs/promises";
import {loadCatalogs} from "../scripts/i18n.mjs";

await loadCatalogs(async url=>JSON.parse(await readFile(url,"utf8")));
