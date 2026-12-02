#!/usr/bin/env node
import { exec } from "child_process";
import { resolve } from "path";

const sentence = "This is a test of the lessac low voice for OpenCode Thought Reader.";
const outFile = resolve("/tmp/test_speak_lessac.wav");

// Simple command to synthesize with Piper directly (using same model)
const cmd = `echo "${sentence}" | piper -m ${resolve("/home/el/projects/voice-assistant/voices/en_US-lessac-low.onnx")} --output-file ${outFile}`;
exec(cmd, (err, stdout, stderr) => {
  if (err) {
    console.error("Error:", err);
    console.error(stderr);
    return;
  }
  console.log("Synthesis completed, file:", outFile);
  console.log("Check with aplay /tmp/test_speak_lessac.wav");
});