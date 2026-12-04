let meta = #{
    name: "implement-tasks",
    description: "Implement Vesper tasks 2-8 in parallel server and web slices, then gate each task",
    when_to_use: "Tasks 2 through 8 are already implemented. Do not run this again. The call is implement-call.",
    phases: [
        #{ title: "Task2", detail: "register, sign in, sign out" },
        #{ title: "Gate2", detail: "mill test and npm run check" },
        #{ title: "Task3", detail: "search, contacts, bookmarks" },
        #{ title: "Gate3", detail: "mill test and npm run check" },
        #{ title: "Task4", detail: "group rooms and invites" },
        #{ title: "Gate4", detail: "mill test and npm run check" },
        #{ title: "Task5", detail: "one direct room per contact pair" },
        #{ title: "Gate5", detail: "mill test and npm run check" },
        #{ title: "Task6", detail: "markdown message log" },
        #{ title: "Gate6", detail: "mill test and npm run check" },
        #{ title: "Task7", detail: "file attach, preview, reject" },
        #{ title: "Gate7", detail: "mill test and npm run check" },
        #{ title: "Task8", detail: "delete and deletion requests" },
        #{ title: "Gate8", detail: "mill test and npm run check" },
        #{ title: "Report", detail: "which tasks passed" },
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
    out.passed == true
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

fn report_text(rows) {
    let text = "# implement-tasks\n\n";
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
    p += "Repo root is /home/worxbend/Projects/vesper. Work only in that checkout. ";
    p += "Task 1 is done. Keep GET /health, WAL, foreign keys, and HealthTests green. ";
    p += "Do not start tasks 9 through 13. Do not add mediasoup, a LiveKit dependency, a Rust process, Pekko Cluster, Redis, TURN, recording, or a WebSocket. ";
    p += "Do not commit, push, or edit docs, tasks/todo.md, or tasks/plan.md. ";
    p += "Read these files before editing: tasks/todo.md for your task, tasks/plan.md field rules, records, errors, and HTTP, docs/pekko.md code style. ";
    p += "Read these skills and follow them on every line you change: ";
    p += "/home/worxbend/.agents/skills/test-driven-development/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/code-complete/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/clean-code-guard/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/code-perfection/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/security-and-hardening/SKILL.md. ";
    p += "Scala: packages com.worxbend.vesper. One public type per file. Explicit result types. No default arguments, no null, no return, no Option#get, no wildcard imports, no var on a case class. ";
    p += "Failure the caller must handle is Either. Methods under 20 lines. Hard line limit 120. At most 4 parameters. No flag arguments. Warnings are failures. ";
    p += "Tests are munit.FunSuite. One scenario per test. Real SQLite file. Follow server/test/src/com/worxbend/vesper/HealthTests.scala: temp database, App.listen(path, 0), stop in finally. ";
    p += "Pekko is classic org.apache.pekko.actor.ActorSystem. Route.toFunction and addToCoordinatedShutdown take the system with (using system). Do not add pekko-actor-typed. ";
    p += "Keep App.listen(database: Path, port: Int). Do not add a defaulted parameter. ";
    p
}

fn contract() {
    let p = "";
    p += "JSON object fields use camelCase. Errors are {error, message}. Codes: 401 unauthenticated, 401 denied, 403 denied, 400 invalid, 409 conflict, 413 too_large, 415 unsupported_type, 429 limited. ";
    p += "Unknown email and wrong password are both 401 denied with the same message. A missing room and a non-member are both 403 denied with the same message. ";
    p += "Cookie name vesper_session. HttpOnly, SameSite=Lax, Path=/. Not Secure. Max-Age 1209600. Does not slide. Sign-out deletes the session row and sets Max-Age=0. ";
    p += "Store only the SHA-256 hex of the cookie value. The raw value is the cookie. ";
    p += "Password is Argon2id via org.bouncycastle:bcprov-jdk18on:1.80 Argon2BytesGenerator, ARGON2_id, memory 19456 KiB, iterations 2, parallelism 1, hash 32 bytes, salt 16 random bytes. Store a PHC string. Never log or store the plain password. Same parameters in tests. ";
    p += "JSON library: com.lihaoyi::upickle:4.1.0. Add it in build.mill only if it is not there. ";
    p += "Email stored lowercase. Handle matches ^[a-z0-9_]{3,20}$ and is immutable. Display name is 1 to 40 characters. Group room name is 1 to 60 characters. Ids are random UUID strings. ";
    p += "Routes under /api except GET /health. Register and sign-in are the only routes without a session. ";
    p += "POST /api/accounts fields email, password, handle, displayName. Response id, email, handle, displayName. ";
    p += "POST /api/session fields email, password. Response id, handle, displayName plus the cookie. ";
    p += "DELETE /api/session signs out. GET /api/account returns the signed-in account: id, email, handle, displayName. PATCH /api/account field displayName. ";
    p += "The sixth POST /api/accounts from one client address in one hour is 429 limited and stores no account. Count every attempt, including invalid bodies. Persist attempts in SQLite. ";
    p += "GET /api/accounts?q= matches handle and display name only, case-insensitive substring, never email, and never matches the email column. Each hit is id, handle, displayName. Empty q returns an empty list. There is no route that lists every account without a query and no route that lists every room. ";
    p += "POST /api/contact-requests field accountId. A self request is 400 invalid. A second pending request in the same direction returns the same row. Response id, fromId, toId, status. ";
    p += "POST /api/contact-requests/{id}/accept and /decline. Accept inserts one unordered contact pair. Decline stores declined and sends no notice. ";
    p += "DELETE /api/contacts/{accountId} removes the contact and does not touch memberships. The 31st new contact request by one account in a day is 429 limited. A duplicate pending return does not count as new. ";
    p += "POST /api/bookmarks field accountId or roomId, never both. Self bookmark is 400. A room bookmark requires membership. An account bookmark may point at any account. Response id and the target id. DELETE /api/bookmarks/{id}. Bookmarks are private. No notice. ";
    p += "POST /api/rooms field name. Creator is the caller. PATCH /api/rooms/{id} renames, creator only, others 403 denied. ";
    p += "POST /api/rooms/{id}/invites field accountId. Invite requires an accepted contact, refuses self, member, and non-contact. A second pending invite for that room and account returns the same row. ";
    p += "POST /api/invites/{id}/accept and POST /api/invites/{id}/revoke. Accept adds a membership. The ninth member is refused and not stored. ";
    p += "GET /api/rooms/{id} for a member: id, name, creatorId, direct, callMode, members as id, handle, displayName. callMode stays idle in these tasks. Direct room name is the other account display name and is not an editable stored name. ";
    p += "POST /api/rooms/direct field accountId. Both must already be contacts. First open inserts the room and both memberships in one transaction. Opener is the creator. Later open by either contact returns the same id and does not start a call. ";
    p += "POST /api/rooms/{id}/messages fields body and clientMessageId. Unique per author. Same id and same body returns the stored row. Same id and different body is 409 conflict. The unique constraint is the check. ";
    p += "GET /api/rooms/{id}/messages?before= returns {messages} at most 50, newest first. before is a message id, not an offset. A message is id, roomId, authorId, body, clientMessageId, kind. Kind text for these tasks. Non-members get 403. The log remains when the room is empty. Commit the row before the HTTP response. There is no socket in these tasks. ";
    p += "Store markdown source. Do not store raw HTML. The page must not execute a script tag that was pasted into the body. ";
    p += "POST /api/rooms/{id}/messages/{messageId}/files is one multipart file field named file, at most 25 MB. jpeg, png, gif, and webp preview. Reject html, htm, svg, js, mjs, exe, dll, bat, cmd, com, msi, sh, jar, apk, and dmg by extension. Also reject sniffed text/html, image/svg+xml, and application/javascript. The browser content type is not enough. A rejected upload is 415 and is not stored. Over 25 MB is 413. ";
    p += "Bytes go under a generated id in a directory next to the database file named files. Write a temporary name, insert the row, then publish. A failed insert deletes the temp file. GET /api/files/{id} checks membership every time. ";
    p += "DELETE /api/messages/{id}: in a direct room either member may delete any message. In a group room only the creator may delete. Another member uses POST /api/messages/{id}/deletion-request. One pending request per message. The same requester gets the same row. A different member gets 409 and does not see that request. ";
    p += "Message JSON includes deletionRequest with id and requesterId only when the viewer is the requester or the creator. Otherwise the field is absent. ";
    p += "POST /api/deletion-requests/{id}/accept deletes the message and its file rows in one transaction, then deletes the bytes. Decline and DELETE /api/deletion-requests/{id} leave the message. Decline is the creator. Cancel is the requester. ";
    p
}

fn server_prompt(id, title, work) {
    let p = "";
    p += rules();
    p += "You are the server owner for task ";
    p += id;
    p += ": ";
    p += title;
    p += ". A web owner is editing only web/ and .gitignore at the same time. Do not edit web/, .gitignore, docs, or tasks. ";
    p += "You may edit server/ and build.mill. Read every file you change. Build on the code already in the tree. ";
    p += "Write the failing test first, then the minimum code. You may run ./mill server.test. Do not run npm. Do not start a server on port 8080. Do not kill the Mill daemon. ";
    p += contract();
    p += "Task work: ";
    p += work;
    p += " Set passed true only if ./mill server.test exited 0 after your change. Put the command result in detail. ";
    p
}

fn web_prompt(id, title, work) {
    let p = "";
    p += rules();
    p += "You are the web owner for task ";
    p += id;
    p += ": ";
    p += title;
    p += ". A server owner is editing server/ and build.mill at the same time. Do not edit server/, build.mill, docs, or tasks. ";
    p += "You may edit web/ only. Task 2 may also append node_modules and dist ignore lines to .gitignore and must not delete the existing sqlite lines. ";
    p += "Read /home/worxbend/.agents/skills/frontend-ui-engineering/SKILL.md. Plain TypeScript in the browser. No React, no UI kit, no LiveKit client. ";
    p += "Vite on port 5173 proxies /api and /ws to http://127.0.0.1:8080. The cookie is HttpOnly, so script reads the session with GET /api/account and fetch uses same-origin credentials. ";
    p += "package.json script check must be tsc --noEmit. Read existing web files and extend them. Do not remove a view a previous task added. ";
    p += "Label every input. Buttons have text. Put form errors in an element with role alert. ";
    p += contract();
    p += "Task work: ";
    p += work;
    p += " Run npm install in web/ if node_modules is missing, then npm run check. Do not run mill. Set passed true only if npm run check exited 0. Put the command result in detail. ";
    p
}

fn gate_prompt(id, title) {
    let p = "";
    p += rules();
    p += "You are the gate for task ";
    p += id;
    p += ": ";
    p += title;
    p += ". The server and web slices just finished. Read the code they wrote. ";
    p += "Run ./mill server.test from the repo root, then npm run check from web/. ";
    p += "If a command fails, fix the cause in server/ or web/ or build.mill, then re-run the failed command once. ";
    p += "Do not add features from a later task. Do not start tasks 9 through 13. Do not commit. ";
    p += "Set passed true only if both commands exited 0 on the last run. detail must quote the last failing line, or say both passed. ";
    p += contract();
    p
}

fn repair_prompt(id, title, prior) {
    let p = "";
    p += gate_prompt(id, title);
    p += " The previous gate said this: ";
    p += prior;
    p += " Fix that failure. Re-run both commands. Set passed true only if both exit 0. ";
    p
}

let tasks = [];
tasks.push(#{
    id: "2",
    title: "Register, sign in, sign out",
    server: "Add accounts, sessions, and registration_attempts tables. Argon2id and upickle dependencies. Routes: POST /api/accounts, POST /api/session, DELETE /api/session, GET /api/account, PATCH /api/account. Tests for a good register and sign-in, a bad handle, a password shorter than 10 or longer than 200, duplicate handle, unknown email, wrong password, the sixth registration, and sign-out making the old cookie fail. Wire routes in App.scala without removing /health.",
    web: "Create the Vite app if web/ is missing. Pages for register, sign in, the signed-in account, display-name edit, and sign out. A refresh on the signed-in page calls GET /api/account. A 401 shows sign in. After sign out, a refresh shows sign in.",
});
tasks.push(#{
    id: "3",
    title: "Search, contacts, and bookmarks",
    server: "Add contact_requests, contacts, and bookmarks. Routes for search, request, accept, decline, remove, bookmark create, and bookmark delete. Tests for search hiding email, self request, duplicate pending request, accept, decline, remove leaving memberships untouched, the 31st request, self bookmark, and a room bookmark before membership existing is refused. No direct-room route in this task.",
    web: "Add web/src/people.ts. Search shows handle and display name and has no email node. A hit can request contact or bookmark. Incoming request can accept or decline. A contact can be removed. A bookmark opens the account card and a contact request, and does not open a call.",
});
tasks.push(#{
    id: "4",
    title: "Group rooms and invites",
    server: "Add rooms, memberships, and invites. Group create, rename, invite, accept, revoke, and GET one room. Tests: non-member and missing room are the same 403, non-contact invite refused, duplicate pending invite returns the same row, revoke, ninth member not stored, creator rename works, other member rename is 403, and no route lists every room.",
    web: "Add web/src/room.ts. Create a group room, show its name to members, invite an accepted contact, accept the invite, and bookmark a room the account belongs to. Do not add a page that lists every room.",
});
tasks.push(#{
    id: "5",
    title: "The direct room",
    server: "POST /api/rooms/direct. One room per contact pair. First open is one transaction with both memberships and the opener as creator. Later open returns that id and does not insert a call. Removing the contact leaves both memberships. A one-sided request cannot open it. Tests for create-once, reopen, and remove-contact.",
    web: "From an accepted contact, open the direct room. Both people use the same room id. Opening it does not start a call. Do not add call buttons.",
});
tasks.push(#{
    id: "6",
    title: "Formatted messages",
    server: "Add messages. Post and page. Tests: member still reads after a new session, page of 50 newest first, before is a message id, same client id and body returns the row, different body is 409, non-member cannot read or write, markdown source is stored. No WebSocket.",
    web: "Add web/src/log.ts. Composer and list. Render bold, italic, strike, code, links, and lists from markdown. Escape HTML first so a pasted script tag is text, not an executed script. Use a text node or an escaped allowlist, not unsanitized innerHTML.",
});
tasks.push(#{
    id: "7",
    title: "Files",
    server: "Add message_files and the files directory beside the database. Attach, download, reject by extension and sniffed bytes. Tests: png stored, html and svg are 415 and absent from disk, over 25 MB is 413, a failed insert leaves no published file, a non-member GET is 403. Deleting a message is task 8. You may delete file rows only from the path task 8 will call, but do not implement deletion rules yet.",
    web: "On the composer, one file input. A png or jpeg from a member renders as an image. Another allowed file is a download link with the original name. Show the server error text for a rejected file.",
});
tasks.push(#{
    id: "8",
    title: "Deletion",
    server: "Add deletion_requests. Direct-room delete by either member removes the message and file bytes. Group-room author who is not creator cannot delete directly. Request, accept, decline, cancel. Tests for those five and for a second member not creating a second request. Accept removes the file row and the bytes.",
    web: "In a direct room, either member gets a delete control. In a group room, the creator gets delete. Another member gets one request control. The creator sees accept and decline. The requester sees cancel. After accept, the message is gone from the list.",
});

let rows = [];
for t in tasks {
    phase("Task" + t.id);
    log("Task " + t.id + " started. Server and web run together.");
    let built = parallel([
        #{
            prompt: server_prompt(t.id, t.title, t.server),
            label: "server-" + t.id,
            capability_mode: "all",
            output_schema: report_schema,
        },
        #{
            prompt: web_prompt(t.id, t.title, t.web),
            label: "web-" + t.id,
            capability_mode: "all",
            output_schema: report_schema,
        },
    ]);
    phase("Gate" + t.id);
    log("Task " + t.id + " gate.");
    let gate = agent(
        gate_prompt(t.id, t.title),
        #{ label: "gate-" + t.id, capability_mode: "all", output_schema: report_schema }
    );
    let ok = is_passed(gate);
    if ok == false {
        log("Task " + t.id + " gate red. One repair.");
        let prior = detail_of(gate);
        let repair = agent(
            repair_prompt(t.id, t.title, prior),
            #{ label: "repair-" + t.id, capability_mode: "all", output_schema: report_schema }
        );
        ok = is_passed(repair);
    }
    rows.push(#{ id: t.id, passed: ok });
    if ok == false {
        log("Task " + t.id + " still red. Later tasks stay unstarted.");
        finish(false, t.id, rows);
    }
}

phase("Report");
log("Tasks 2 through 8 passed. Tasks 9 through 13 were not started.");
finish(true, "", rows);
