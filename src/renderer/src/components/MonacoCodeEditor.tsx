import { useEffect, useRef } from 'react'
import { monaco } from '../lib/monaco'

interface MonacoCodeEditorProps {
  filePath: string
  defaultValue: string
  languageId: string
  onChange: (value: string) => void
  onSave: () => void
}

export function MonacoCodeEditor({
  filePath,
  defaultValue,
  languageId,
  onChange,
  onSave
}: MonacoCodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  onChangeRef.current = onChange
  onSaveRef.current = onSave

  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }

    const editor = monaco.editor.create(container, {
      value: defaultValue,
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
    const subscription = editor.onDidChangeModelContent(() => {
      onChangeRef.current(editor.getValue())
    })
    editor.addAction({
      id: 'placewright.save-file',
      label: 'Save file',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => {
        onSaveRef.current()
      }
    })

    return () => {
      subscription.dispose()
      editor.dispose()
      editorRef.current = null
    }
    // Mount-once: the parent remounts this component via key when the file or
    // editor revision changes. Keeping this effect mount-only prevents a Save
    // (which updates the loaded baseline) from resetting the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <div className="monaco-host" ref={containerRef} data-testid="monaco-editor" />
}
