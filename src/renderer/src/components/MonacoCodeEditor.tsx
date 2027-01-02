import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import type { SeleneDiagnostic } from '@shared/contracts'
import { ROBLUE_THEME_TOKENS } from '@shared/themeTokens'
import { monaco } from '../lib/monaco'
import { getDocumentThemeMode, useResolvedThemeMode } from '../lib/theme'

export interface MonacoCodeEditorHandle {
  /** Read the current full document text. Called on save/tab switch, never per keystroke. */
  getValue: () => string
  /** Replace the document text and treat it as the new saved baseline (Discard/Reload). */
  setValue: (content: string) => void
  /** Replace the whole document through an undoable edit (StyLua formatting). */
  applyFormat: (content: string) => void
  /** Mark a version as saved (defaults to the current version) and return whether edits remain. */
  markSaved: (versionId?: number | null) => boolean
  /** Alternative version id of the current model, captured before an async save. */
  getVersionId: () => number | null
  isDirty: () => boolean
  /** Move the cursor to a 1-based line/column and reveal it in the viewport. */
  revealLine: (line: number, column?: number) => void
  /** Replace the `selene` marker set for this file's Monaco model. */
  setDiagnostics: (markers: SeleneDiagnostic[]) => void
  /** Return true if Monaco has an open widget or non-empty selection that Escape should clear first. */
  hasDismissibleUi: () => boolean
  focus: () => void
}

interface MonacoCodeEditorProps {
  filePath: string
  /** Initial document shown in the editor (may be an unsaved draft). */
  defaultValue: string
  /** Last saved content used as the dirty baseline; defaults to defaultValue. */
  savedValue?: string
  languageId: string
  fontSize?: number
  /** Optional legacy hook. CodeView no longer passes it to avoid per-keystroke string copies. */
  onChange?: (value: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onCursorChange?: (line: number, column: number) => void
  onSave: () => void
  /** Called before the editor instance is disposed so callers can snapshot drafts. */
  onBeforeDispose?: (value: string | null, dirty: boolean) => void
}

const CURSOR_THROTTLE_MS = 40

function clampLine(line: number, lineCount: number): number {
  const value = Number.isFinite(line) ? Math.trunc(line) : 1
  return Math.min(Math.max(1, value), Math.max(1, lineCount))
}

function clampColumn(column: number, maxColumn: number): number {
  const value = Number.isFinite(column) ? Math.trunc(column) : 1
  return Math.min(Math.max(1, value), Math.max(1, maxColumn))
}

function diagnosticMarkers(
  model: monaco.editor.ITextModel,
  diagnostics: SeleneDiagnostic[]
): monaco.editor.IMarkerData[] {
  const lineCount = model.getLineCount()
  return diagnostics.map((diagnostic) => {
    const startLineNumber = clampLine(diagnostic.line, lineCount)
    const startColumn = clampColumn(diagnostic.column, model.getLineMaxColumn(startLineNumber))
    const endLineNumber = Math.max(
      startLineNumber,
      clampLine(diagnostic.endLine || startLineNumber, lineCount)
    )
    const endColumn = clampColumn(
      diagnostic.endColumn || startColumn,
      model.getLineMaxColumn(endLineNumber)
    )
    return {
      severity:
        diagnostic.severity === 'error'
          ? monaco.MarkerSeverity.Error
          : monaco.MarkerSeverity.Warning,
      startLineNumber,
      startColumn,
      endLineNumber,
      endColumn,
      message: diagnostic.code ? `${diagnostic.message} (${diagnostic.code})` : diagnostic.message,
      code: diagnostic.code || undefined,
      source: 'selene'
    }
  })
}

export const MonacoCodeEditor = forwardRef<MonacoCodeEditorHandle, MonacoCodeEditorProps>(
  function MonacoCodeEditor(
    {
      filePath,
      defaultValue,
      savedValue,
      languageId,
      fontSize = 13,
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
    const resolvedTheme = useResolvedThemeMode()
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
        applyFormat(content: string): void {
          const editor = editorRef.current
          const model = editor?.getModel()
          if (!editor || !model) {
            return
          }
          if (model.getValue() === content) {
            return
          }
          // Keep formatting as its own undo stop so Ctrl+Z restores the
          // pre-format buffer in one step without touching the saved baseline.
          editor.pushUndoStop()
          editor.executeEdits('stylua-format', [
            {
              range: model.getFullModelRange(),
              text: content,
              forceMoveMarkers: true
            }
          ])
          editor.pushUndoStop()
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
        revealLine(line: number, column?: number): void {
          const editor = editorRef.current
          const model = editor?.getModel()
          if (!editor || !model) {
            return
          }
          const safeLine = clampLine(line, model.getLineCount())
          const safeColumn = clampColumn(column ?? 1, model.getLineMaxColumn(safeLine))
          editor.setPosition({ lineNumber: safeLine, column: safeColumn })
          editor.revealLineInCenter(safeLine)
          editor.focus()
          onCursorChangeRef.current?.(safeLine, safeColumn)
        },
        setDiagnostics(markers: SeleneDiagnostic[]): void {
          const editor = editorRef.current
          const model = editor?.getModel()
          if (!editor || !model) {
            return
          }
          monaco.editor.setModelMarkers(model, 'selene', diagnosticMarkers(model, markers))
        },
        hasDismissibleUi(): boolean {
          const editor = editorRef.current
          if (editor) {
            const selections = editor.getSelections()
            if (selections && (selections.length > 1 || selections.some((s) => !s.isEmpty()))) {
              return true
            }
          }
          return (
            containerRef.current?.querySelector(
              '.find-widget.visible, .suggest-widget.visible, .parameter-hints-widget.visible, .rename-box.visible, .monaco-hover'
            ) !== null
          )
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
        theme: ROBLUE_THEME_TOKENS[getDocumentThemeMode()].monaco.id,
        ariaLabel: `Code editor: ${filePath}`,
        automaticLayout: true,
        minimap: { enabled: false },
        folding: true,
        glyphMargin: false,
        lineNumbersMinChars: 3,
        lineDecorationsWidth: 12,
        fontSize,
        lineHeight: Math.round(fontSize * 1.6),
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
          editor.executeEdits('roblue-restore-draft', [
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
        const nextDirty = currentModel.getAlternativeVersionId() !== savedVersionIdRef.current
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
        id: 'roblue.save-file',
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

    useEffect(() => {
      monaco.editor.setTheme(ROBLUE_THEME_TOKENS[resolvedTheme].monaco.id)
    }, [resolvedTheme])

    return <div className="monaco-host" ref={containerRef} data-testid="monaco-editor" />
  }
)
