import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { filterFolderUploadFiles, insertPromptMention, MAX_ATTACHMENTS } from "../src/lib/composer-suggest.ts";

test("insertPromptMention formats files, folders, root and paths with spaces cleanly", () => {
  assert.deepEqual(insertPromptMention("", 0, "web/src/App.tsx", "file"), {
    text: "@web/src/App.tsx ",
    caret: 17,
  });

  assert.deepEqual(insertPromptMention("Se på", 5, "web/src/components", "dir"), {
    text: "Se på @web/src/components/ ",
    caret: 27,
  });

  // Trailing slash is normalized (no double slash) and spaces are quoted.
  assert.deepEqual(insertPromptMention("Sjekk ", 6, "min mappe/sub/", "dir"), {
    text: 'Sjekk @"min mappe/sub/" ',
    caret: 24,
  });

  // Project root uses @./
  assert.deepEqual(insertPromptMention("", 0, ".", "dir"), {
    text: "@./ ",
    caret: 4,
  });
  assert.deepEqual(insertPromptMention("", 0, "", "dir"), {
    text: "@./ ",
    caret: 4,
  });

  // Mid-text insertion adds leading space when needed and does not duplicate trailing space.
  assert.deepEqual(insertPromptMention("Se her etterpå", 6, "docs", "dir"), {
    text: "Se her @docs/ etterpå",
    caret: 13,
  });
});

test("filterFolderUploadFiles excludes VCS/dependency trees and caps to remaining slots", () => {
  const mixed = [
    { name: "HEAD", webkitRelativePath: "repo/.git/HEAD" },
    { name: "pkg.json", webkitRelativePath: "repo/node_modules/a/pkg.json" },
    { name: ".DS_Store", webkitRelativePath: "repo/.DS_Store" },
    { name: "index.ts", webkitRelativePath: "repo/src/index.ts" },
    { name: "readme.md", webkitRelativePath: "repo/readme.md" },
    { name: "extra.ts", webkitRelativePath: "repo/src/extra.ts" },
  ];

  const capped = filterFolderUploadFiles(mixed, 2);
  assert.deepEqual(capped.files.map((f) => f.name), ["index.ts", "readme.md"]);
  assert.equal(capped.excludedCount, 3);
  assert.equal(capped.truncatedCount, 1);
  assert.match(capped.notice ?? "", new RegExp(`maks ${MAX_ATTACHMENTS}`));

  const onlyExcluded = filterFolderUploadFiles(mixed.slice(0, 3), 5);
  assert.equal(onlyExcluded.files.length, 0);
  assert.equal(onlyExcluded.excludedCount, 3);
  assert.match(onlyExcluded.notice ?? "", /utelatte filer/i);

  const noSlots = filterFolderUploadFiles(mixed.slice(3), 0);
  assert.equal(noSlots.files.length, 0);
  assert.equal(noSlots.truncatedCount, 3);
  assert.match(noSlots.notice ?? "", new RegExp(`opptil ${MAX_ATTACHMENTS}`));
});

test("Composer paperclip opens AttachmentMenu with disk file/folder pickers and project browser", () => {
  const composerSource = readFileSync(fileURLToPath(new URL("../src/components/Composer.tsx", import.meta.url)), "utf8");
  const menuSource = readFileSync(fileURLToPath(new URL("../src/components/AttachmentMenu.tsx", import.meta.url)), "utf8");

  assert.match(composerSource, /AttachmentMenu/);
  assert.match(composerSource, /webkitdirectory/);
  assert.match(composerSource, /Legg ved filer eller mapper/);
  assert.match(menuSource, /Velg filer…/);
  assert.match(menuSource, /Velg mappe…/);
  assert.match(menuSource, /data-select-folder/);
  assert.match(menuSource, /data-select-file/);
  assert.match(menuSource, /data-attach-current-dir/);
  assert.match(menuSource, /listWorkspaceFiles/);
  assert.match(menuSource, /searchWorkspaceFiles/);
});
