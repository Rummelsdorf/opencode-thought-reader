// @ts-nocheck — OpenTUI/Solid JSX is provided by the OpenCode TUI runtime.
import { Plugin } from "@opencode/plugin/tui"
import { createSignal } from "solid-js"
import { clampVolume, readRuntimeState, writeRuntimeState, type RuntimeState } from "./runtime-state"

const VOLUME_STEP = 0.1

/**
 * On-screen controls for the Thought Reader.
 *
 * The TUI and the server plugin run in separate processes, so the controls
 * cannot share memory with the speech queue. They persist `{ muted, volume }`
 * to a small JSON file that the server reads before every sentence.
 */
export default Plugin.define({
  id: "thought-reader.cli",
  setup(context) {
    const [state, setState] = createSignal<RuntimeState>({ muted: false, volume: 1 })
    let disposed = false
    let writes: Promise<void> = Promise.resolve()
    let pendingWrites = 0

    const refresh = async () => {
      // Do not overwrite a click that is still being persisted.
      if (pendingWrites > 0) return
      const next = await readRuntimeState()
      if (disposed) return
      if (next.muted !== state().muted || next.volume !== state().volume) setState(next)
    }
    void refresh()
    // Another TUI instance (or a manual edit) may change the file.
    const timer = setInterval(() => void refresh(), 1000)

    const update = (patch: Partial<RuntimeState>) => {
      const next: RuntimeState = {
        muted: patch.muted ?? state().muted,
        volume: clampVolume(patch.volume ?? state().volume),
      }
      setState(next)
      // Serialise writes so rapid clicks cannot finish out of order.
      pendingWrites++
      writes = writes
        .then(() => writeRuntimeState(next))
        .catch(() => undefined)
        .finally(() => {
          pendingWrites--
        })
    }

    const toggleMute = () => update({ muted: !state().muted })
    const volumeDown = () => update({ volume: state().volume - VOLUME_STEP })
    const volumeUp = () => update({ volume: state().volume + VOLUME_STEP })

    const themeText = () => context.theme?.text
    const normalColor = () => themeText()?.base ?? "#FFFFFF"
    const dimColor = () => "#888888"

    const unregister = context.ui.slot({
      append: "session.composer.top",
      render: () => (
        <box flexDirection="row" gap={1}>
          <text
            selectable={false}
            fg={state().muted ? dimColor() : normalColor()}
            onMouseDown={toggleMute}
          >
            {state().muted ? "[muted]" : "[mute]"}
          </text>
          <text selectable={false} fg={dimColor()} onMouseDown={volumeDown}>
            [vol-]
          </text>
          <text selectable={false} fg={dimColor()} onMouseDown={volumeUp}>
            [vol+]
          </text>
          <text selectable={false} fg={dimColor()}>
            {Math.round(state().volume * 100)}%
          </text>
        </box>
      ),
    })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "thought-reader.mute",
          title: "Thought Reader: Toggle mute",
          group: "Thought Reader",
          bind: "ctrl+alt+m",
          palette: true,
          run: toggleMute,
        },
        {
          id: "thought-reader.volume-up",
          title: "Thought Reader: Volume up",
          group: "Thought Reader",
          bind: "ctrl+alt+up",
          palette: true,
          run: volumeUp,
        },
        {
          id: "thought-reader.volume-down",
          title: "Thought Reader: Volume down",
          group: "Thought Reader",
          bind: "ctrl+alt+down",
          palette: true,
          run: volumeDown,
        },
      ],
    }))

    return () => {
      disposed = true
      clearInterval(timer)
      unregister()
    }
  },
})
