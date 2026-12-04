let meta = #{
    name: "finish-look",
    description: "Finish the Vesper evening-room screens without new product features",
    when_to_use: "Polish the existing web screens into the evening-room look. Does not commit. Does not add call, contact, or account behavior.",
    phases: [
        #{ title: "Look", detail: "three screens, read only" },
        #{ title: "Build", detail: "one pass on web/ for the kept gaps" },
        #{ title: "Check", detail: "typecheck, web tests, and screenshots" },
        #{ title: "Report", detail: "what changed and what is still open" },
    ],
};

let look_schema = #{
    "type": "object",
    "required": ["gaps"],
    "properties": #{
        "gaps": #{
            "type": "array",
            "maxItems": 2,
            "items": #{
                "type": "object",
                "required": ["screen", "change"],
                "properties": #{
                    "screen": #{ "type": "string" },
                    "change": #{ "type": "string" },
                },
            },
        },
    },
};

let report_schema = #{
    "type": "object",
    "required": ["passed", "detail"],
    "properties": #{
        "passed": #{ "type": "boolean" },
        "detail": #{ "type": "string" },
    },
};

fn text_of(r, key) {
    if r == () {
        return "";
    }
    if r.success != true {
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

fn take_gaps(bucket, result) {
    if result == () {
        return bucket;
    }
    if result.success != true {
        return bucket;
    }
    let out = result.output;
    if out == () {
        return bucket;
    }
    if type_of(out) != "map" {
        return bucket;
    }
    let gaps = out["gaps"];
    if type_of(gaps) != "array" {
        return bucket;
    }
    for gap in gaps {
        if bucket.len() >= 5 {
            return bucket;
        }
        if type_of(gap) == "map" {
            let screen = gap["screen"];
            let change = gap["change"];
            if type_of(screen) == "string" && type_of(change) == "string" && change != "" {
                bucket.push(screen + ": " + change);
            }
        }
    }
    bucket
}

fn rules() {
    let p = "";
    p += "Repo root is /home/worxbend/Projects/vesper. ";
    p += "The web app is plain TypeScript in web/. No React, no new dependency, no external font. ";
    p += "Vite CSP blocks webfonts. Stay on the system fonts already named in web/src/style.css. ";
    p += "The look is already the evening room: night #121820, ink #f4efe4, muted #c5ced8, lamp #e7b15a, alert #ffb4a8, line #2c3a4c, stage #0b0e13. ";
    p += "Display serif for titles and names. UI sans for controls. The call stage is the one bold piece. ";
    p += "Do not invent a second brand, a purple theme, or a marketing landing page. ";
    p += "Do not add TURN, recording, a public room list, a block list, email, a DM product, or a new route. ";
    p += "Do not change server code, tasks/todo.md, or docs. Do not commit or push. ";
    p += "Do not check a human-review checkbox. ";
    p += "Keep [hidden] { display: none !important } in style.css. ";
    p += "Keep .call-audio at height 0 with overflow hidden so remote audio can still play. ";
    p += "User-controlled strings stay on textContent. Do not use innerHTML. ";
    p += "Ports 8080, 5173, and 7880 may already be in use. Do not kill them and do not start a second API or Vite. ";
    p
}

fn look_prompt(screen, files) {
    let p = rules();
    p += "Read these files before you answer: " + files + ". ";
    p += "Screen: " + screen + ". ";
    p += "Use read_file. Do not edit. Do not answer from memory. ";
    p += "Return at most 2 gaps. A gap is a concrete visual defect on that screen: overlap, a control that does not line up, a focus ring on a non-control, unreadable contrast, or a layout that breaks under 400px. ";
    p += "change is one sentence naming the file and the CSS or DOM edit. ";
    p += "An empty gaps list is valid after you have read the files and the screen already holds. ";
    p += "Do not ask for a new feature, a new page, motion, or a new color palette. ";
    p
}

phase("Look");
log("Read sign-in, people, and the open room.");
let looks = parallel([
    #{
        prompt: look_prompt("Sign in, Register, and Account", "web/src/view.ts web/src/markup.ts web/src/fields.ts web/src/style.css web/index.html"),
        label: "look-door",
        capability_mode: "read-only",
        output_schema: look_schema,
    },
    #{
        prompt: look_prompt("People", "web/src/people.ts web/src/style.css"),
        label: "look-people",
        capability_mode: "read-only",
        output_schema: look_schema,
    },
    #{
        prompt: look_prompt("Open room, call stage, and log", "web/src/room.ts web/src/call-view.ts web/src/log.ts web/src/style.css"),
        label: "look-room",
        capability_mode: "read-only",
        output_schema: look_schema,
    },
]);

let lines = [];
for seen in looks {
    lines = take_gaps(lines, seen);
}
if lines.len() >= 5 {
    log("Kept 5 visual gaps.");
} else {
    log("Kept " + lines.len().to_string() + " visual gaps.");
}

let gap_text = "";
for line in lines {
    gap_text += line;
    gap_text += "\n";
}

phase("Build");
let build_ok = true;
let build_detail = "No visual gap. Build skipped.";
if lines.len() == 0 {
    log("No visual gap. Build skipped.");
} else {
    log("Apply the kept gaps in web/.");
    let build_prompt = rules();
    build_prompt += "Read /home/worxbend/.agents/skills/frontend-design/SKILL.md, /home/worxbend/.agents/skills/frontend-ui-engineering/SKILL.md, /home/worxbend/.agents/skills/code-complete/code-complete.nano.md, and /home/worxbend/.agents/skills/code-perfection/SKILL.md before editing. ";
    build_prompt += "Edit only files under web/. Apply only these gaps:\n";
    build_prompt += gap_text;
    build_prompt += "Skip a gap that needs a new feature, a new dependency, or a server change, and say so in detail. ";
    build_prompt += "Keep functions under 20 lines. ";
    build_prompt += "From web/, run npm run check and node --test src/*.test.ts. ";
    build_prompt += "Set passed true only if both commands exit 0 and every applied edit is in web/. detail names the files you changed.";
    let built = agent(build_prompt, #{
        label: "build-look",
        capability_mode: "all",
        output_schema: report_schema,
    });
    build_ok = is_passed(built);
    build_detail = text_of(built, "detail");
    if build_detail == "" {
        build_detail = "build returned no detail";
    }
}

phase("Check");
let check_ok = build_ok;
let check_detail = "Check skipped.";
if lines.len() == 0 {
    log("Nothing to recheck.");
} else {
    log("Retest the web app and screenshot the open pages.");
    let check_prompt = rules();
    check_prompt += "Do not edit product code unless a web test or tsc is red because of the look pass. ";
    check_prompt += "From web/, run npm run check and node --test src/*.test.ts. ";
    check_prompt += "If http://127.0.0.1:5173/ answers, screenshot sign-in at 1280 and 390, and a signed-in room if you can register through the local API. ";
    check_prompt += "Write screenshots under /tmp/vesper-look/. Do not write passwords into the repo. ";
    check_prompt += "Do not stop LiveKit, the API, or Vite. ";
    check_prompt += "The build pass said: " + build_detail + ". ";
    check_prompt += "Set passed true only if npm run check and the web tests exit 0. detail quotes the pass count and which screenshots you saved.";
    let checked = agent(check_prompt, #{
        label: "check-look",
        capability_mode: "all",
        output_schema: report_schema,
    });
    check_ok = is_passed(checked);
    check_detail = text_of(checked, "detail");
    if check_detail == "" {
        check_detail = "check returned no detail";
    }
}

phase("Report");
let text = "# finish-look\n\n";
text += "gaps:\n";
if gap_text == "" {
    text += "none\n";
} else {
    text += gap_text;
}
text += "\nbuild: ";
text += build_detail;
text += "\ncheck: ";
text += check_detail;
text += "\n";
let path = write_scratch_file("report.md", text);
let all_ok = build_ok && check_ok;
complete(#{ ok: all_ok, path: path, report: text });
