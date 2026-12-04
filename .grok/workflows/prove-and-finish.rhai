let meta = #{
    name: "prove-and-finish",
    description: "Test the current Vesper app, name only the real gaps, then fix those gaps",
    when_to_use: "Prove the vesper checkout against tasks/todo.md and the Meet-conversation goal, then implement only the failures. Does not commit.",
    phases: [
        #{ title: "Unit", detail: "server tests and web tests together" },
        #{ title: "Live", detail: "LiveKit, Pekko, Vite, and a browser pass" },
        #{ title: "Analyze", detail: "gaps against the plan and the idea" },
        #{ title: "Fix", detail: "only the named gaps" },
        #{ title: "Retest", detail: "the checks that failed" },
        #{ title: "Report", detail: "what passed and what is still open" },
    ],
};

let report_schema = #{
    "type": "object",
    "required": ["passed", "detail"],
    "properties": #{
        "passed": #{ "type": "boolean" },
        "detail": #{ "type": "string" },
        "gaps": #{ "type": "string" },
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

fn text_of(r, key) {
    if r == () {
        return "";
    }
    let out = r.output;
    if out == () {
        return "";
    }
    if type_of(out) != "map" {
        return "";
    }
    let value = out[key];
    if type_of(value) != "string" {
        return "";
    }
    value
}

fn detail_of(r) {
    let d = text_of(r, "detail");
    if d == "" {
        return "no detail";
    }
    d
}

fn has_gaps(r) {
    let g = text_of(r, "gaps");
    if g == "" {
        return false;
    }
    let trimmed = g;
    trimmed.trim();
    trimmed != "" && trimmed != "none"
}

fn report_text(unit_ok, live_ok, gaps, fix_ok) {
    let text = "# prove-and-finish\n\n";
    text += "unit: ";
    if unit_ok { text += "passed\n"; } else { text += "failed\n"; }
    text += "live: ";
    if live_ok { text += "passed\n"; } else { text += "failed\n"; }
    text += "gaps: ";
    text += gaps;
    text += "\nfix: ";
    if fix_ok { text += "passed\n"; } else { text += "not run or failed\n"; }
    text
}

fn rules() {
    let p = "";
    p += "Repo root is /home/worxbend/Projects/vesper. ";
    p += "The success test is two signed-in members finishing a conversation they would have put on Meet: contacts, one room, a log line, and a LiveKit voice call. ";
    p += "Read docs/ideas/vesper.md, tasks/plan.md, tasks/todo.md, and docs/adr/0006-livekit-for-the-call.md before you judge a gap. ";
    p += "Do not add TURN, deploy, recording, egress, SIP, Redis, Pekko Cluster, a public room list, a block list, email push, or mediasoup. ";
    p += "Do not commit or push. Do not kill the Mill daemon. Stop only the com.worxbend.vesper.App process and containers you started. ";
    p += "Pekko reads LIVEKIT_API_KEY and LIVEKIT_API_SECRET. The LiveKit URL in this tree is ws://127.0.0.1:7880. ";
    p += "The API secret must never be written into web/. ";
    p
}

let unit_jobs = [
    #{
        prompt: rules() + "Run ./mill server.test from the repo root. Do not edit files. Set passed true only if the command exits 0. detail is the last 30 lines, including any failed test name.",
        label: "server-tests",
        capability_mode: "all",
        output_schema: report_schema,
    },
    #{
        prompt: rules() + "From web/, run npm run check and then node --test src/*.test.ts. Do not edit files. Set passed true only if both exit 0. detail is the failing test name or the pass counts.",
        label: "web-tests",
        capability_mode: "all",
        output_schema: report_schema,
    },
];

phase("Unit");
log("Unit tests in parallel.");
let unit = parallel(unit_jobs);
let unit_ok = true;
for item in unit {
    if is_passed(item) == false {
        unit_ok = false;
    }
}

phase("Live");
log("Live servers and the browser story.");
let live_prompt = rules();
live_prompt += "You are the live check. Do not edit the repo. Write scripts only under /tmp/vesper-live/. ";
live_prompt += "Start one official livekit/livekit-server container in dev mode, publishing 7880 and 7881 on 127.0.0.1. Read its log and use the dev key and secret it prints. ";
live_prompt += "First start Pekko with those variables unset and record that GET /health is 200 and no livekit-server process was spawned by Java. Stop that process. ";
live_prompt += "Start Pekko again with the dev key and secret. Start Vite from web/ on 5173. ";
live_prompt += "With HTTP, prove register, sign-in, sign-out, search without email, mutual contact, bookmark, group invite, the same direct room, a message, a rejected html upload, deletion, a non-member 403, start voice, decline with no token, and accept returning one token. ";
live_prompt += "Then use a headless Chromium, installed under /tmp if needed, with a fake microphone. Two pages sign in as the two members, join the same room, accept voice, and each must see the other's audio track. ";
live_prompt += "Also load the log and record whether a bold mark renders and a pasted script tag stays text. ";
live_prompt += "Camera, mute, and screen share: drive them if the page exposes them. If the headless browser cannot share a screen, write that limit. Do not call it a product failure. ";
live_prompt += "Stop Vite, the App process, and the container when you finish, including on failure. ";
live_prompt += "Write the evidence to /tmp/vesper-live/report.md. Set passed true only if the HTTP story and the two-member audio track both succeeded. detail names the first failure or says both succeeded.";
let live = agent(live_prompt, #{
    label: "live-check",
    capability_mode: "all",
    output_schema: report_schema,
});
let live_ok = is_passed(live);

phase("Analyze");
log("Compare the run with the plan.");
let analyze_prompt = rules();
analyze_prompt += "Read /tmp/vesper-live/report.md if it exists. Unit passed: ";
if unit_ok { analyze_prompt += "yes. "; } else { analyze_prompt += "no. "; }
analyze_prompt += "Live passed: ";
if live_ok { analyze_prompt += "yes. "; } else { analyze_prompt += "no. "; }
analyze_prompt += "Unit detail: " + detail_of(unit[0]) + " | " + detail_of(unit[1]) + ". ";
analyze_prompt += "Live detail: " + detail_of(live) + ". ";
analyze_prompt += "Do not edit the repo. gaps is none when the success test is proven. ";
analyze_prompt += "Otherwise gaps is a numbered list of product defects only, each with the file or route that is wrong. ";
analyze_prompt += "A missing human review is not a defect. A headless screen-share limit is not a defect. ";
analyze_prompt += "Do not propose a new feature. Set passed true when gaps is written. detail is the same list.";
let analysis = agent(analyze_prompt, #{
    label: "analyze",
    capability_mode: "read-only",
    output_schema: report_schema,
});

let gaps = text_of(analysis, "gaps");
if gaps == "" {
    gaps = detail_of(analysis);
}
let fix_ok = true;
let need_fix = false;
if unit_ok == false || live_ok == false || has_gaps(analysis) {
    need_fix = true;
}

if need_fix {
    phase("Fix");
    log("Fix only the named gaps.");
    let fix_prompt = rules();
    fix_prompt += "Read /home/worxbend/.agents/skills/test-driven-development/SKILL.md and /home/worxbend/.agents/skills/code-perfection/SKILL.md before editing. ";
    fix_prompt += "Fix only these gaps: " + gaps + ". ";
    fix_prompt += "If a gap is only that Chromium or Docker was missing, install or start it and re-run the live check. Do not change product code for that. ";
    fix_prompt += "Write a failing test first for a code defect. Keep App.listen(Path, Int). No default arguments, no null, no wildcard imports. ";
    fix_prompt += "Re-run ./mill server.test and, from web/, npm run check. Set passed true only if the gaps are closed and both commands exit 0. detail quotes the last failure or says closed.";
    let fix = agent(fix_prompt, #{
        label: "fix-gaps",
        capability_mode: "all",
        output_schema: report_schema,
    });
    fix_ok = is_passed(fix);
    if fix_ok == false {
        log("Fix red. One repair.");
        let repair_prompt = fix_prompt + " The last attempt said: " + detail_of(fix);
        let repair = agent(repair_prompt, #{
            label: "repair-gaps",
            capability_mode: "all",
            output_schema: report_schema,
        });
        fix_ok = is_passed(repair);
    }
    phase("Retest");
    log("Re-run the live story after the fix.");
    let again = agent(live_prompt, #{
        label: "live-again",
        capability_mode: "all",
        output_schema: report_schema,
    });
    live_ok = is_passed(again);
    if live_ok == false {
        fix_ok = false;
    }
} else {
    phase("Fix");
    log("No product gap. Fix skipped.");
    phase("Retest");
    log("Live already passed. Retest skipped.");
}

phase("Report");
let text = report_text(unit_ok, live_ok, gaps, fix_ok && live_ok);
let path = write_scratch_file("report.md", text);
let all_ok = unit_ok && live_ok && fix_ok;
complete(#{ ok: all_ok, path: path, report: text });
