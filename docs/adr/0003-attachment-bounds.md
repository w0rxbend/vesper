# Room files are member-only and typed

Accepted.

Messages may carry images and other files because a text-only log was rejected. Each file is at most 25 MB. jpeg, png, gif, and webp can preview in the log. Any other allowed file is a download. HTML, SVG, and executables are rejected, by extension and by sniffed type, not by the browser's claimed type. Bytes are stored under a generated id, never under the browser's filename. Only a member of that room can fetch the bytes. Deleting the message deletes the file rows and then the bytes. The room is not a public file host.
