let meta = #{
    name: "implement-call",
    description: "Implement Vesper tasks 9-13, the LiveKit call, on the existing Pekko app",
    when_to_use: "Add the LiveKit call to the vesper checkout. Tasks 1-8 already pass. Does not commit. No mediasoup, RoomService, TURN, or recording.",
    phases: [
        #{ title: "Task9", detail: "sign a join token" },
        #{ title: "Gate9", detail: "mill test and npm run check" },
        #{ title: "Task10", detail: "room socket and roster" },
        #{ title: "Gate10", detail: "mill test and npm run check" },
        #{ title: "Task11", detail: "start, accept, decline" },
        #{ title: "Gate11", detail: "mill test and npm run check" },
        #{ title: "Task12", detail: "voice in the browser" },
        #{ title: "Gate12", detail: "mill test and npm run check" },
        #{ title: "Task13", detail: "video, screen share, leave" },
        #{ title: "Gate13", detail: "mill test and npm run check" },
        #{ title: "Report", detail: "which call tasks passed" },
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
    let text = "# implement-call\n\n";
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
    p += "Repo root is /home/worxbend/Projects/vesper. Tasks 1 through 8 already pass. Build on that code. Do not rewrite it except where this task says to call it. ";
    p += "Read tasks/todo.md for your task, tasks/plan.md WebSocket and Call and Errors, docs/pekko.md WebSocket and Call, and docs/adr/0006-livekit-for-the-call.md. ";
    p += "Read these skills and follow them on every line you change: ";
    p += "/home/worxbend/.agents/skills/test-driven-development/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/code-complete/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/clean-code-guard/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/code-perfection/SKILL.md, ";
    p += "/home/worxbend/.agents/skills/security-and-hardening/SKILL.md. ";
    p += "Scala: package com.worxbend.vesper. One public type per file. Explicit result types. No default arguments, no null, no return, no Option#get, no wildcard imports, no var on a case class. ";
    p += "Failure the caller must handle is Either. Methods under 20 lines. Hard line limit 120. At most 4 parameters. No flag arguments. Warnings are failures. ";
    p += "Tests are munit.FunSuite. One scenario per test. Real SQLite. Follow HealthTests: temp database, App.listen(path, 0), stop in finally. Keep App.listen(Path, Int). ";
    p += "HTTP stays on classic org.apache.pekko.actor.ActorSystem. Route.toFunction uses (using system). Do not hand the route an ActorRef parameter. App may close over a guardian it created. ";
    p += "Do not commit, push, or edit docs, tasks/todo.md, or tasks/plan.md. Do not add mediasoup, RoomService, a Rust process, Pekko Cluster, Redis, TURN, egress, SIP, or recording. ";
    p += "Do not put the LiveKit API secret in web/. Do not spawn livekit-server from the Pekko process. Existing health, account, contact, room, message, and file tests must stay green. ";
    p
}

fn token_rules() {
    let p = "";
    p += "Sign with io.livekit.server.AccessToken from io.livekit:livekit-server:0.10.0. Read that class in the resolved jar before calling it. ";
    p += "Use RoomJoin, RoomName, CanPublish, and CanSubscribe. Do not hand-roll the JWT. Do not add RoomCreate, RoomAdmin, RoomList, or SIP grants. ";
    p += "Identity is the account id. Room name is the Vesper room id. TTL is 10 minutes. ";
    p += "Tests pass the key and secret into the signer. Do not require LIVEKIT_API_KEY at process start. GET /health works with those variables unset. ";
    p += "Missing secret or a closed LiveKit port on accept is HTTP 503 and error unavailable. It is not denied. The log still serves. ";
    p += "Dev browser URL is ws://127.0.0.1:7880. Reachability is a TCP connect to that host and port, passed in as a value. Tests use a closed port. Do not skip the suite when livekit-server is absent. ";
    p
}

fn server_prompt(id, title, work) {
    let p = "";
    p += rules();
    p += token_rules();
    p += "You are the server owner for task ";
    p += id;
    p += ": ";
    p += title;
    p += ". A web owner may be editing web/ at the same time. Do not edit web/, docs, or tasks. You may edit server/ and build.mill. ";
    p += "Write the failing test first, then the minimum code. You may run ./mill server.test. Do not run npm. Do not bind port 8080. Do not kill the Mill daemon. ";
    p += "Task work: ";
    p += work;
    p += " Set passed true only if ./mill server.test exited 0. Put the command result in detail. ";
    p
}

fn web_prompt(id, title, work) {
    let p = "";
    p += rules();
    p += token_rules();
    p += "You are the web owner for task ";
    p += id;
    p += ": ";
    p += title;
    p += ". The server owner is editing server/ and build.mill. Do not edit those, docs, or tasks. You may edit web/ only. ";
    p += "Read /home/worxbend/.agents/skills/frontend-ui-engineering/SKILL.md. Plain TypeScript. No React. ";
    p += "Keep the Vite proxy and the existing register, people, room, and log views. Label every new control. Buttons have text. Errors go in an element with role alert. ";
    p += "The LiveKit client SDK is the npm package livekit-client. The API secret never appears in this package. The page uses the token our socket returns. ";
    p += "Task work: ";
    p += work;
    p += " Run npm install in web/ if needed, then npm run check. Do not run mill. Set passed true only if npm run check exited 0. Put the command result in detail. ";
    p
}

fn gate_prompt(id, title) {
    let p = "";
    p += rules();
    p += "You are the gate for task ";
    p += id;
    p += ": ";
    p += title;
    p += ". Read the code just written. From the repo root run ./mill server.test, then from web/ run npm run check. ";
    p += "If a command fails, fix the cause once, then re-run the failed command once. Do not add a later task. Do not commit. ";
    p += "Set passed true only if both commands exited 0 on the last run. detail quotes the last failing line, or says both passed. A manual listening check is not required for passed. ";
    p += token_rules();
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
    id: "9",
    title: "Sign a LiveKit join token",
    server: "Add the SDK dependency. A signer returns a token whose identity is the account id and whose room is the Vesper room id. Tests: the SDK verifier or the signed claims accept the right secret and reject a wrong one; grants are room join, publish, and subscribe; lifetime is 10 minutes; server.run does not spawn a process named livekit-server. No RoomService class is constructed.",
    web: "",
});
tasks.push(#{
    id: "10",
    title: "Room socket, roster, and ring",
    server: "Add org.apache.pekko::pekko-actor-typed:2.0.0. GET /ws requires the session cookie. A non-member is closed before any token is signed. The room actor keeps connected account ids and the call mode, not messages. After the existing message route commits, both joined members receive that message. A failed commit pushes nothing. Do not implement startCall, acceptRing, or declineRing in this task. No produce, consume, or DTLS command exists.",
    web: "Add web/src/socket.ts. A signed-in member in an open room connects to /ws and sends join. Show connection failure in the existing alert. Do not add call buttons yet.",
});
tasks.push(#{
    id: "11",
    title: "Start, accept, and decline",
    server: "On the socket from task 10, implement startCall for voice or video, acceptRing, and declineRing. Commit call_started before the ring push. The starter is not rung. Decline mints no token and removes no member. Accept checks membership again and returns one token. A second start writes no second call_started and does not change the mode. A non-member gets no token. Do not call RoomService. Tests cover those cases with a closed LiveKit port returning 503 unavailable and with a reachable check that returns true so the suite does not need the binary.",
    web: "In the open room, a member can start voice or start video, and another member sees the ring. Decline and accept are buttons. Accept stores the returned token in memory and does not connect to LiveKit yet. The ring does not request a microphone or a camera.",
});
tasks.push(#{
    id: "12",
    title: "Voice",
    server: "Keep the task 11 rules. Add a test only if the voice call_started and call_ended lines, and a declined ring with no token, are not already asserted. Do not publish or inspect audio bytes.",
    web: "On accept of a voice call, connect to ws://127.0.0.1:7880 with livekit-client and the token, and publish the microphone only. Do not publish a camera. Decline does not construct a LiveKit room. Leave the screen-share control for task 13.",
});
tasks.push(#{
    id: "13",
    title: "Video, screen share, and leave",
    server: "Screen share does not change the stored mode. The last leave commits one call_ended and sets the row idle. A restart that finds a non-idle row writes that end line once and not twice. Accept against a closed port returns 503 unavailable and no token. The room, the log, and the files remain. No recording.",
    web: "Video enables the camera only after the member allows it. Screen share is a second tile and does not send a mode change. Mute and camera off use the LiveKit connection, not a new socket command. The last leave returns the room to the log with the call ended.",
});

let rows = [];
for t in tasks {
    phase("Task" + t.id);
    log("Task " + t.id + " started.");
    let jobs = [];
    jobs.push(#{
        prompt: server_prompt(t.id, t.title, t.server),
        label: "server-" + t.id,
        capability_mode: "all",
        output_schema: report_schema,
    });
    if t.web != "" {
        jobs.push(#{
            prompt: web_prompt(t.id, t.title, t.web),
            label: "web-" + t.id,
            capability_mode: "all",
            output_schema: report_schema,
        });
    }
    parallel(jobs);
    phase("Gate" + t.id);
    log("Task " + t.id + " gate.");
    let gate = agent(
        gate_prompt(t.id, t.title),
        #{ label: "gate-" + t.id, capability_mode: "all", output_schema: report_schema }
    );
    let ok = is_passed(gate);
    if ok == false {
        log("Task " + t.id + " gate red. One repair.");
        let repair = agent(
            repair_prompt(t.id, t.title, detail_of(gate)),
            #{ label: "repair-" + t.id, capability_mode: "all", output_schema: report_schema }
        );
        ok = is_passed(repair);
    }
    rows.push(#{ id: t.id, passed: ok });
    if ok == false {
        log("Task " + t.id + " still red. Later call tasks stay unstarted.");
        finish(false, t.id, rows);
    }
}

phase("Report");
log("Tasks 9 through 13 passed. No mediasoup and no commit.");
finish(true, "", rows);
