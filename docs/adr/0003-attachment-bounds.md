# Room files are member-only and typed

Accepted for the type rules. The size sentence in the next paragraph is superseded by [ADR 0009](0009-object-storage-for-files.md). This record stays 0003.

Messages may carry images and other files because a text-only log was rejected. Each file is at most 25 MB. jpeg, png, gif, and webp can preview in the log. Any other allowed file is a download. HTML, SVG, and executables are rejected, by extension and by sniffed type, not by the browser's claimed type. Bytes are stored under a generated id, never under the browser's filename. Only a member of that room can fetch the bytes. Deleting the message deletes the file rows and then the bytes. The room is not a public file host.

The 25 MB sentence above is the part ADR 0009 supersedes. An upload session has no 25 MB cap. The one-request route still refuses a body over 25 MB, because that route is one HTTP body. The type rules in this paragraph stay: no HTML, no SVG, and no executables, judged by extension and by sniffed bytes. Preview images stay member-only. ADR 0009 adds which audio and video types may play inline.
