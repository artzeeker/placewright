import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { monaco } from '../lib/monaco'

export interface MonacoCodeEditorHandle {
  /** Read the current full document text. Called on save/tab switch, never per keystroke. */
  getValue: () => string
  /** Replace the document text and treat it as the new saved baseline (Discard/Reload). */
  setValue: (content: string) => void
  /** Mark a version as saved (defaults to the current version) and return whether edits remain. */
  markSaved: (versionId?: number | null) => boolean
  /** Alternative version id of the current model, captured before an async save. */
  getVersionId: () => number | null
  isDirty: () => boolean
  focus: () => void
}

interface MonacoCodeEditorProps {
  filePath: string
  /** Initial document shown in the editor (may be an unsaved draft). */
  defaultValue: string
  /** Last saved content used as the dirty baseline; defaults to defaultValue. */
  savedValue?: string
  languageId: string
  /** Optional legacy hook. CodeView no longer passes it to avoid per-keystroke string copies. */
  onChange?: (value: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onCursorChange?: (line: number, column: number) => void
  onSave: () => void
  /** Called before the editor instance is disposed so callers can snapshot drafts. */
  onBeforeDispose?: (value: string | null, dirty: boolean) => void
}

const CURSOR_THROTTLE_MS = 40

export const MonacoCodeEditor = forwardRef<MonacoCodeEditorHandle, MonacoCodeEditorProps>(
  function MonacoCodeEditor(
    {
      filePath,
      defaultValue,
      savedValue,
      languageId,
      onChange,
      onDirtyChange,
      onCursorChange,
      onSave,
      onBeforeDispose
    },
    ref
  ): React.JSX.Element {
    const containerRef = useRef<HTMLDivElement | null>(null)
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
    const savedVersionIdRef = useRef<number>(0)
    const dirtyRef = useRef(false)
    const defaultValueRef = useRef(defaultValue)
    defaultValueRef.current = defaultValue

    const onChangeRef = useRef(onChange)
    const onDirtyChangeRef = useRef(onDirtyChange)
    const onCursorChangeRef = useRef(onCursorChange)
    const onSaveRef = useRef(onSave)
    const onBeforeDisposeRef = useRef(onBeforeDispose)
    onChangeRef.current = onChange
    onDirtyChangeRef.current = onDirtyChange
    onCursorChangeRef.current = onCursorChange
    onSaveRef.current = onSave
    onBeforeDisposeRef.current = onBeforeDispose

    const cursorTimerRef = useRef<number | null>(null)
    const pendingCursorRef = useRef<{ line: number; column: number } | null>(null)
    const suppressDirtyRef = useRef(false)

    useImperativeHandle(
      ref,
      () => ({
        getValue(): string {
          const editor = editorRef.current
          return editor ? editor.getValue() : defaultValueRef.current
        },
        setValue(content: string): void {
          const editor = editorRef.current
          if (!editor) {
            return
          }
          suppressDirtyRef.current = true
          try {
            editor.setValue(content)
          } finally {
            suppressDirtyRef.current = false
          }
          const model = editor.getModel()
          if (model) {
            savedVersionIdRef.current = model.getAlternativeVersionId()
          }
          const nextDirty = false
          if (dirtyRef.current !== nextDirty) {
            dirtyRef.current = nextDirty
            onDirtyChangeRef.current?.(nextDirty)
          }
          const position = editor.getPosition()
          if (position) {
            onCursorChangeRef.current?.(position.lineNumber, position.column)
          }
        },
        markSaved(versionId?: number | null): boolean {
          const editor = editorRef.current
          const model = editor?.getModel()
          if (!editor || !model) {
            return false
          }
          savedVersionIdRef.current =
            typeof versionId === 'number' ? versionId : model.getAlternativeVersionId()
          const nextDirty = model.getAlternativeVersionId() !== savedVersionIdRef.current
          if (nextDirty !== dirtyRef.current) {
            dirtyRef.current = nextDirty
            onDirtyChangeRef.current?.(nextDirty)
          }
          return nextDirty
        },
        getVersionId(): number | null {
          return editorRef.current?.getModel()?.getAlternativeVersionId() ?? null
        },
        isDirty(): boolean {
          const model = editorRef.current?.getModel()
          if (!model) {
            return dirtyRef.current
          }
          return model.getAlternativeVersionId() !== savedVersionIdRef.current
        },
        focus(): void {
          editorRef.current?.focus()
        }
      }),
      []
    )

    useEffect(() => {
      const container = containerRef.current
      if (!container) {
        return
      }

      const baseline = savedValue ?? defaultValue
      const editor = monaco.editor.create(container, {
        value: baseline,
        language: languageId,
        theme: 'placewright-dark',
        ariaLabel: `Code editor: ${filePath}`,
        automaticLayout: true,
        minimap: { enabled: false },
        folding: true,
        glyphMargin: false,
        lineNumbersMinChars: 3,
        lineDecorationsWidth: 12,
        fontSize: 13,
        lineHeight: 21,
        fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, 'Courier New', monospace",
        fontLigatures: false,
        padding: { top: 12, bottom: 12 },
        scrollBeyondLastLine: false,
        renderLineHighlight: 'all',
        renderWhitespace: 'selection',
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        cursorSmoothCaretAnimation: 'on',
        detectIndentation: true,
        insertSpaces: true,
        tabSize: 4,
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        scrollbar: {
          verticalScrollbarSize: 10,
          horizontalScrollbarSize: 10,
          useShadows: false
        },
        wordWrap: 'off'
      })

      editorRef.current = editor
      const model = editor.getModel()
      if (model) {
        savedVersionIdRef.current = model.getAlternativeVersionId()
        // Restore an unsaved draft as a single edit on top of the saved baseline so
        // undo can walk back to the saved version id and clear the dirty flag.
        if (defaultValue !== baseline) {
          editor.executeEdits('placewright-restore-draft', [
            {
              range: model.getFullModelRange(),
              text: defaultValue,
              forceMoveMarkers: true
            }
          ])
          const lastLine = model.getLineCount()
          editor.setPosition({
            lineNumber: lastLine,
            column: model.getLineMaxColumn(lastLine)
          })
        }
        dirtyRef.current = model.getAlternativeVersionId() !== savedVersionIdRef.current
      }

      const scheduleCursor = (line: number, column: number): void => {
        pendingCursorRef.current = { line, column }
        if (cursorTimerRef.current !== null) {
          return
        }
        cursorTimerRef.current = window.setTimeout(() => {
          cursorTimerRef.current = null
          const pending = pendingCursorRef.current
          if (pending) {
            onCursorChangeRef.current?.(pending.line, pending.column)
          }
        }, CURSOR_THROTTLE_MS)
      }

      let disposed = false
      let dirtyCheckScheduled = false
      const checkDirty = (): void => {
        dirtyCheckScheduled = false
        if (disposed) {
          return
        }
        const currentModel = editor.getModel()
        if (!currentModel) {
          return
        }
        // Monaco finalizes the alternative version id after firing content
        // events (notably for undo/redo), so re-check on a microtask.
        const nextDirty =
          currentModel.getAlternativeVersionId() !== savedVersionIdRef.current
        if (nextDirty !== dirtyRef.current) {
          dirtyRef.current = nextDirty
          onDirtyChangeRef.current?.(nextDirty)
        }
      }

      const contentSubscription = editor.onDidChangeModelContent(() => {
        if (suppressDirtyRef.current) {
          return
        }
        if (!dirtyCheckScheduled) {
          dirtyCheckScheduled = true
          queueMicrotask(checkDirty)
        }
        if (onChangeRef.current) {
          const currentModel = editor.getModel()
          if (currentModel) {
            onChangeRef.current(currentModel.getValue())
          }
        }
      })

      const cursorSubscription = editor.onDidChangeCursorPosition((event) => {
        scheduleCursor(event.position.lineNumber, event.position.column)
      })

      const initialPosition = editor.getPosition()
      if (initialPosition) {
        onCursorChangeRef.current?.(initialPosition.lineNumber, initialPosition.column)
      }

      const saveAction = editor.addAction({
        id: 'placewright.save-file',
        label: 'Save file',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
        run: () => {
          onSaveRef.current()
        }
      })

      return () => {
        disposed = true
        if (cursorTimerRef.current !== null) {
          clearTimeout(cursorTimerRef.current)
          cursorTimerRef.current = null
        }
        const currentModel = editor.getModel()
        const dirtyAtDispose = currentModel
          ? currentModel.getAlternativeVersionId() !== savedVersionIdRef.current
          : dirtyRef.current
        const valueAtDispose = dirtyAtDispose ? editor.getValue() : null
        try {
          onBeforeDisposeRef.current?.(valueAtDispose, dirtyAtDispose)
        } catch {
          // Snapshot hooks must never block editor teardown.
        }
        // Dispose the registered action and all subscriptions to avoid leaking
        // editor commands/listeners across file switches.
        saveAction.dispose()
        cursorSubscription.dispose()
        contentSubscription.dispose()
        editor.dispose()
        editorRef.current = null
      }
      // Mount-once: CodeView remounts this component via `key` when the active
      // file or editor revision changes. Keeping this mount-only avoids resetting
      // Monaco on saves or parent re-renders.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return <div className="monaco-host" ref={containerRef} data-testid="monaco-editor" />
  }
)
