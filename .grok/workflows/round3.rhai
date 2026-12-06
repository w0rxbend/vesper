let meta = #{
    name: "round3",
    description: "Analyze the Vesper checkout, then implement full-text search and files of any size",
    when_to_use: "Implement tasks/round3-plan.md. Search track then files track. Does not commit. OCI stays unproven unless credentials are already in the environment.",
    phases: [
        #{ title: "Analyze", detail: "compare the tree to the plan" },
        #{ title: "Spikes", detail: "MinIO calls and FTS timings" },
        #{ title: "Search", detail: "index, API, around, room and global search" },
        #{ title: "Files", detail: "blob store, uploads, downloads, client" },
        #{ title: "Ship", detail: "OCI doc and ADRs" },
        #{ title: "Followup", detail: "fix only unmet acceptance criteria" },
    ],
};

let report_schema = #{
    "type": "object",
    "required": ["passed", "detail"],
    "properties": #{
        "passed": #{ "type": "boolean" },
        "detail": #{ "type": "string" },
    },
};

let gap_schema = #{
    "type": "object",
    "required": ["gaps"],
    "properties": #{
        "gaps": #{
            "type": "array",
            "maxItems": 8,
            "items": #{
                "type": "object",
                "required": ["task", "miss"],
                "properties": #{
                    "task": #{ "type": "string" },
                    "miss": #{ "type": "string" },
                },
            },
        },
    },
};

fn is_passed(r) {
    if r == () {
        return false;
    }
    if r.success != true {
        return false;
    }
    let out = r.output;
    if out == () {
        return false;
    }
    if type_of(out) != "map" {
        return false;
    }
    let flag = out.passed;
    if flag == () {
        return true;
    }
    flag == true
}

fn detail_of(r) {
    if r == () {
        return "no result";
    }
    let out = r.output;
    if out == () {
        return "no output";
    }
    if type_of(out) != "map" {
        return "output was not a map";
    }
    let d = out.detail;
    if type_of(d) != "string" {
        return "no detail";
    }
    d
}

fn gap_count(r) {
    if r == () {
        return 0;
    }
    if r.success != true {
        return 0;
    }
    if type_of(r.output) != "map" {
        return 0;
    }
    let g = r.output.gaps;
    if g == () {
        return 0;
    }
    if type_of(g) != "array" {
        return 0;
    }
    g.len()
}

fn report_text(rows) {
    let text = "# round3\n\n";
    for row in rows {
        text += "task ";
        text += row.id;
        text += ": ";
        if row.passed == true {
            text += "passed\n";
        } else {
            text += "failed\n";
        }
    }
    text
}

fn finish(ok, stopped, rows) {
    let text = report_text(rows);
    if stopped != "" {
        text += "\nStopped on task ";
        text += stopped;
        text += ".\n";
    }
    let path = write_scratch_file("report.md", text);
    complete(#{ ok: ok, stopped: stopped, path: path, report: text });
}

fn rules() {
    let p = "";
    p += "Repo root is /home/worxbend/Projects/vesper. Work only in that checkout, plus /tmp/vesper-s3-spike for the storage spike. ";
    p += "Read tasks/round3-plan.md for your task before you edit. Read tasks/round3-gaps.md and any tasks/round3-spike-*.md that already exist. Read the files your task names, and the callers of any function you change. ";
    p += "Read and follow these skills on every line you change: ";
    p += "/home/worxbend/.agents/skills/test-driven-development/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/code-complete/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/clean-code-guard/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/code-perfection/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/code-review-and-quality/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/security-and-hardening/SKILL.md. ";
    p += "Web UI also follows /home/worxbend/.agents/skills/frontend-ui-engineering/SKILL.md. ";
    p += "Scala 3.3.9, Mill, -Werror, Java 17. Package com.worxbend.vesper. One public type per file. Explicit result types. No default arguments, no null, no return, no Option#get, no wildcard imports, no var on a case class. ";
    p += "Failure the caller must handle is Either. Methods under 20 lines. Hard line limit 120. At most 4 parameters. No flag arguments. No swallowed errors. Warnings are failures. ";
    p += "Tests are munit.FunSuite. One scenario per test. Real SQLite. Follow the existing suite: temp database, App.listen, stop in finally. ";
    p += "HTTP stays on classic org.apache.pekko.actor.ActorSystem. Typed actors are spawned the way App.scala already does. Do not add a new framework. ";
    p += "The web app is React, Vite, vitest, and zod. Match the components that are already there. ";
    p += "Do not commit, push, or edit tasks/plan.md, tasks/todo.md, or tasks/round3-plan.md. ";
    p += "Do not add OpenSearch, Meilisearch, ClamAV, mediasoup, or a second search service. ";
    p += "The server builds every FTS MATCH expression. Client text is plain words. Quote each term. Add a prefix star only to the last term. ";
    p += "Snippets use U+0002 and U+0003. The client renders mark elements. The server never returns HTML for a hit. ";
    p += "A search returns only rooms the caller belongs to now, joined in the same SQL. ";
    p += "Keep the ADR 0003 type rules: no HTML, SVG, or executables. ";
    p += "Storage credentials and presigned URLs never reach logs or the browser except the URL the browser must use. Presigned URL lifetime is 5 minutes. ";
    p += "Do not VACUUM the database. message_sequence must keep preventing rowid reuse. ";
    p += "Leave the LiveKit compose service in place. Smallest change that meets the task. No extra features. ";
    p
}

fn gate_prompt(id, title) {
    let p = "";
    p += rules();
    p += "You are the gate for task ";
    p += id;
    p += ": ";
    p += title;
    p += ". Read the code just written. From the repo root run ./mill --ticker false server.test and then ./mill server.compile. ";
    p += "From web/ run npm test and npm run check. Do not run npm run e2e. Do not bind port 8080. Do not kill the Mill daemon. ";
    p += "If a command fails, fix the cause once, then re-run the failed command once. Do not start a later task. Do not commit. ";
    p += "Set passed true only if the last run of each of those four commands exited 0. detail quotes the last failing line, or says all four passed. ";
    p
}

fn repair_prompt(id, title, prior) {
    let p = "";
    p += gate_prompt(id, title);
    p += " The previous gate said this: ";
    p += prior;
    p += " Fix that failure only. Re-run the four commands. Set passed true only if all four exit 0. ";
    p
}

fn task_prompt(id, title, work) {
    let p = "";
    p += rules();
    p += "You own task ";
    p += id;
    p += ": ";
    p += title;
    p += ". Write the failing test first when the task adds behavior. You may edit server/ and web/ and the docs your task names. ";
    p += "You may run ./mill server.test and, in web/, npm test and npm run check. Do not run the full end-to-end suite. Do not bind port 8080. Do not kill the Mill daemon. ";
    p += "Task work: ";
    p += work;
    p += " Set passed true only if your new tests passed. Put the command result in detail. ";
    p
}

fn run_task(id, title, work, schema) {
    log("Task " + id + " started.");
    agent(
        task_prompt(id, title, work),
        #{ label: "task-" + id, capability_mode: "all", output_schema: schema }
    );
    log("Task " + id + " gate.");
    let gate = agent(
        gate_prompt(id, title),
        #{ label: "gate-" + id, capability_mode: "all", output_schema: schema }
    );
    let ok = is_passed(gate);
    if ok == false {
        log("Task " + id + " gate red. One repair.");
        let repair = agent(
            repair_prompt(id, title, detail_of(gate)),
            #{ label: "repair-" + id, capability_mode: "all", output_schema: schema }
        );
        ok = is_passed(repair);
    }
    ok
}

fn keep(rows, id, ok) {
    rows.push(#{ id: id, passed: ok });
    if ok == false {
        log("Task " + id + " still red. Later tasks stay unstarted.");
        finish(false, id, rows);
    }
    rows
}

let rows = [];

phase("Analyze");
log("Compare the checkout to tasks/round3-plan.md.");
let analyze_prompt = "";
analyze_prompt += rules();
analyze_prompt += "Read tasks/round3-plan.md and the current server and web code it names. Use grep and read_file. Do not answer from memory. ";
analyze_prompt += "Write tasks/round3-gaps.md. Include facts that differ from the plan section What exists today, the real file paths for each task, and any defect that would make a later task fail. ";
analyze_prompt += "Do not edit any other file. Do not implement a task. Set passed true only after the gaps file is written. detail is one sentence on the largest gap. ";
agent(
    analyze_prompt,
    #{ label: "analyze", capability_mode: "all", output_schema: report_schema }
);

phase("Spikes");
log("Storage spike and search spike.");
let spike_storage = "";
spike_storage += rules();
spike_storage += "Task 1. Prove these calls against MinIO in Docker: create a multipart upload, upload a part, complete, abort, a presigned GET with response-content-disposition, a ranged GET, a lifecycle rule that aborts incomplete uploads, and a browser-style PUT of a part to a presigned URL whose CORS preflight allows http://localhost:5173 and exposes ETag. ";
spike_storage += "Use AWS SDK for Java v2, artifact software.amazon.awssdk:s3, the URL-connection HTTP client, path-style access, a fixed region, and checksum calculation and validation of WHEN_REQUIRED. ";
spike_storage += "Put the throwaway program in /tmp/vesper-s3-spike only. Write the pass or fail table to tasks/round3-spike-storage.md. ";
spike_storage += "If OCI credentials are not already in the environment, record OCI as not run. Do not invent a bucket. Do not edit server Scala. ";
spike_storage += "Draft docs/adr/0009-object-storage-for-files.md with the SDK settings that worked. Upload mode for local MinIO is direct only if the presigned PUT and CORS check passed. Say OCI is unproven, so the server must keep proxy mode. ";
spike_storage += "Set passed true only if the MinIO program exited 0 and the table file exists. ";
let spike_search = "";
spike_search += rules();
spike_search += "Task 2. Add server/load/search-load.mjs beside read-load.mjs. It builds a temporary SQLite file with the current messages shape plus search_text and an external-content FTS5 table messages_fts, tokenizer unicode61 remove_diacritics 2, prefix 2 3. ";
spike_search += "Seed as close to 1000000 messages over 2000 rooms as this machine can finish, and record the count you actually ran. Measure build time, extra bytes per message, and p50 and p95 for a room-scoped query and an all-rooms query that joins membership. ";
spike_search += "Record EXPLAIN QUERY PLAN. Also time the same queries with the trigram tokenizer on a smaller sample. Write the numbers to tasks/round3-spike-search.md. Do not edit server Scala. Do not add trigram to the product. ";
spike_search += "Set passed true if the script ran and the numbers file exists, even when p95 is over the plan budget. The file must say whether the budget held. ";
parallel([
    #{ prompt: spike_storage, label: "spike-storage", capability_mode: "all", output_schema: report_schema },
    #{ prompt: spike_search, label: "spike-search", capability_mode: "all", output_schema: report_schema },
]);
log("Spikes finished. Implementation uses the written design even if a budget or OCI line failed.");

phase("Search");
let search_tasks = [];
search_tasks.push(#{
    id: "3",
    title: "Searchable text and the FTS index",
    work: "Task 3. Add messages.search_text, computed in Scala when a message is written: markdown syntax removed, link text kept, URL reduced to its host. Create external-content messages_fts and file_names_fts with AFTER INSERT and AFTER DELETE triggers. Tokenizer unicode61 remove_diacritics 2, prefix 2 3. No trigram. Backfill existing rows in batches at startup and log the count. A deleted message or file leaves the index through the trigger. Migration is additive and runs once. Use Schema.addColumnIfMissing. Copy the invites table rebuild in RoomTables.scala only if a rebuild is required. Tests: markdown to text, triggers, backfill of a database that already has rows. Do not add the HTTP search route.",
});
search_tasks.push(#{
    id: "4",
    title: "Search API",
    work: "Task 4. Add GET /api/search with q and optional roomId, authorId, has=file, before, after, sort of relevance or recent, and offset. The server builds the MATCH expression. Bounds: query 2 to 200 characters, at most 10 terms, 50 hits per page, stop at 500 total with hasMore false, a 2 second statement timeout, and 30 searches per minute per account. A roomId the caller is not in is 403. Hits include room, author, time, kind, a snippet, and file name hits. Tests: a non-member is hidden, FTS operators and the double-quote character do not cause a 500, filters, paging, and the rate limit. Do not build the web UI.",
});
search_tasks.push(#{
    id: "5",
    title: "Load history around a message",
    work: "Task 5. Add GET /api/rooms/{id}/messages?around={messageId} with 25 before, the message, and 25 after, plus hasOlder and hasNewer. Authorization matches the existing message read. Unknown id and a room mismatch use the same denial the message routes already use. In web/src/lib/sync/roomSync.ts a room may hold separate history islands that merge when they touch, with no duplicate ids. Eviction stays inside the existing cap. Delta sync and read markers keep working. Unit tests for merge and eviction. Do not add the search bar.",
});
search_tasks.push(#{
    id: "6",
    title: "Search inside a room",
    work: "Task 6. Ctrl or Cmd+F in a room opens a search bar. One query parser for room search and global search: from, has:file, before, after, and quoted phrases. A web worker scans cached messages in lower case with accents removed and shows local hits before the server returns. Server results replace them. Enter and Shift+Enter step through matches. A match outside the cache uses the around API and highlights that message. Escape restores focus. A live region announces the count. Render snippet markers as mark elements. Never build HTML from the snippet string. Tests for the parser, marker rendering, and worker normalization.",
});
search_tasks.push(#{
    id: "7",
    title: "Search across all rooms",
    work: "Task 7. A search panel opens from a Quick switcher entry named Search messages and from Ctrl or Cmd+Shift+F. Filter chips for room, person, has file, and a date range. Results group by room and sort by relevance or date. File hits render as file cards. Recent searches live in IndexedDB per account and are removed on sign-out with the rest of the cache. A click opens the room at that message. At 390 px the panel is a full-screen sheet. Component tests for the chips and keyboard movement of results.",
});
for t in search_tasks {
    rows = keep(rows, t.id, run_task(t.id, t.title, t.work, report_schema));
}

phase("Files");
let file_tasks = [];
file_tasks.push(#{
    id: "8",
    title: "BlobStore on local disk",
    work: "Task 8. Add a BlobStore interface and move today's disk code behind LocalDiskBlobStore. Rebuild message_files to add storage and storage_key and drop the 25 MB CHECK, using the invites rebuild in RoomTables.scala. Old rows stay storage disk and still download. Do not change the route size cap in this task. No code outside the file package touches a disk path. Tests: a database with existing file rows still serves them, and upload and download go through the interface. Existing file tests stay green.",
});
file_tasks.push(#{
    id: "9",
    title: "S3BlobStore and MinIO",
    work: "Task 9. Read the storage spike table. Implement S3BlobStore with those SDK settings, including WHEN_REQUIRED checksums. Add VESPER_STORAGE of disk or s3, plus endpoint, region, bucket, key, secret, path-style, and upload mode. s3 with a missing setting refuses startup and names the variable. Credentials are never logged. Add MinIO and a one-shot init container to docker-compose.yml: create the bucket, CORS for http://localhost:5173 and http://127.0.0.1:5173, and a lifecycle rule that aborts incomplete multipart uploads after 2 days. Pin the image by digest. Update .env.example. The unset upload mode is proxy. Integration test against MinIO when Docker works, and skip with a clear message when Docker is absent. Keep the LiveKit service.",
});
file_tasks.push(#{
    id: "10",
    title: "Upload sessions API",
    work: "Task 10. Add the uploads table and the routes from plan decision 11: create, part targets in direct and proxy mode, list parts, complete, and abort. Part size is the max of 8 MiB and ceil(size / 9000). A proxy part is at most 64 MiB. Complete checks the final size, reads the first 4 KiB, and sniffs the type. A refused type deletes the object, returns 415, and attaches nothing. Another account gets 403 on list, sign, complete, and abort. VESPER_MAX_FILE_BYTES and VESPER_ACCOUNT_QUOTA_BYTES default to 0, which means no cap beyond storage. The daily byte budget becomes configurable. The 10 files per message limit stays. A sweeper aborts sessions idle for more than 24 hours. Tests cover authorization, part numbers, quota, expiry, and both modes against MinIO when Docker works.",
});
file_tasks.push(#{
    id: "11",
    title: "Downloads by presigned redirect",
    work: "Task 11. GET /api/files/{id} checks membership. For s3 in direct mode, answer 302 to a 5 minute presigned GET with a safe content disposition and content type. Proxy mode and disk files stream through Pekko with HTTP range support. HTML-looking and unknown types are attachments. Previewable images, audio, and video are inline. A non-member gets 403 and never a URL. Never log the presigned URL. Update the CSP in StaticSite.scala and web/vite.config.ts so img-src, media-src, and connect-src can allow the storage origin when s3 is configured. Tests: redirect headers, disposition rules, and a range on the disk path.",
});
file_tasks.push(#{
    id: "12",
    title: "Upload manager in the browser",
    work: "Task 12. Chunked parallel uploads from File.slice. Never read a whole file into memory. Plan parts, send 3 or 4 at a time, and retry one part with backoff. Keep session state in IndexedDB keyed by name, size, lastModified, and room. Pause, resume, and cancel. Uploads continue when the user changes rooms. After a reload, picking the same file resumes and does not resend finished parts. The outbox sends the message with uploading attachments. Remove the 25 MB check in web/src/lib/files.ts. Unit tests: part planning, retry, fingerprint match, and the outbox.",
});
file_tasks.push(#{
    id: "13",
    title: "Large media in the log",
    work: "Task 13. Inline players for mp4, webm, mp3, ogg, and m4a. An image over the threshold renders as a file card and does not download until clicked. States uploading, paused, failed, and ready are visible and keyboard usable, including progress and errors on the attachment. Component tests for those states.",
});
file_tasks.push(#{
    id: "14",
    title: "Move existing files to object storage",
    work: "Task 14. A one-shot idempotent --move-files command copies each disk file to storage, checks size and sha256, flips the row to s3, and deletes the disk copy only after the copy is verified. A second run changes nothing. An interrupted run leaves every file readable from disk or storage. It reports counts and any file it could not move. Tests against MinIO use a mix of moved and unmoved rows and a simulated failure. Skip that test with a clear message when Docker is absent.",
});
for t in file_tasks {
    rows = keep(rows, t.id, run_task(t.id, t.title, t.work, report_schema));
}

phase("Ship");
let ship_tasks = [];
ship_tasks.push(#{
    id: "15",
    title: "OCI deployment notes",
    work: "Task 15. Write docs/deploy-oci.md for the bucket, a Customer Secret Key, the namespace and region endpoint, CORS when mode is direct, the lifecycle rule, and the Vesper settings. Add a startup self-check that the bucket is reachable and writable when VESPER_STORAGE is s3. If OCI credentials are absent, do not call OCI. The doc must say the live OCI check was not run. Update README.md only with the new storage settings and a pointer to that doc. Do not claim OCI was verified.",
});
ship_tasks.push(#{
    id: "16",
    title: "Decisions and review",
    work: "Task 16. Finish ADR 0009. Write ADR 0010 for full-text search. Update ADR 0003 so the size cap is superseded by ADR 0009 and the type rules stay. Read docs/review-2026-12.md first and append a round 3 section. Do not delete the existing review. Record only findings you read in the current code. Fix a finding only when you can show it. Reject the rest with a reason in that section.",
});
for t in ship_tasks {
    rows = keep(rows, t.id, run_task(t.id, t.title, t.work, report_schema));
}

phase("Followup");
log("Check acceptance criteria against the tree.");
let review_prompt = "";
review_prompt += rules();
review_prompt += "Read tasks/round3-plan.md acceptance criteria and the code that claims to meet them. Use grep and read_file. Do not edit. ";
review_prompt += "Return at most 8 gaps. Each gap is a task number and one unmet criterion you can point at in a file. An empty list is valid when you checked the criteria and they hold. Do not list style nits. ";
let review = agent(
    review_prompt,
    #{ label: "followup-review", capability_mode: "read-only", output_schema: gap_schema }
);
let encoded = "[]";
if gap_count(review) > 0 {
    encoded = json_encode(review.output.gaps);
}
log("Follow-up fixes.");
let follow_prompt = "";
follow_prompt += rules();
follow_prompt += "Fix only the gaps in this JSON array. An empty array means do not add behavior. JSON: ";
follow_prompt += encoded;
follow_prompt += " Then run ./mill --ticker false server.test from the repo root and npm test, npm run check, and npm run e2e from web/. ";
follow_prompt += "If Playwright browsers or a display are missing, say so in detail and do not treat that as a product failure. ";
follow_prompt += "Set passed true only when every listed gap is fixed and server.test, npm test, and npm run check exited 0. ";
let follow = agent(
    follow_prompt,
    #{ label: "followup-fix", capability_mode: "all", output_schema: report_schema }
);
let follow_ok = is_passed(follow);
if follow_ok == false {
    log("Follow-up red. One repair.");
    let repair = agent(
        repair_prompt("followup", "unmet acceptance criteria", detail_of(follow)),
        #{ label: "followup-repair", capability_mode: "all", output_schema: report_schema }
    );
    follow_ok = is_passed(repair);
}
rows = keep(rows, "followup", follow_ok);
log("Round 3 run finished.");
finish(follow_ok, "", rows);
