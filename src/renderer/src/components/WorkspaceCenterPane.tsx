import type {
  AgentDetection,
  AgentId,
  FeatureAgentConfig,
  Project
} from '@shared/contracts'
import type { ChatWorkspaceController } from '../hooks/useChatWorkspace'
import { ChatToolsDialog } from './ChatToolsDialog'
import { ChatView } from './ChatView'

export type { DiffSource } from './QuickDiffModal'

interface WorkspaceCenterPaneProps {
  project: Project
  chat: ChatWorkspaceController
  agent: AgentDetection | null
  featureAgentConfig?: FeatureAgentConfig
  isChatActive: boolean
  leftCollapsed: boolean
  rightCollapsed: boolean
  onExpandLeft: () => void
  onExpandRight: () => void
  onSelectAgent: (agentId: AgentId) => void
  onSetChatFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoStarter: () => void
  onGoSettings: () => void
  onOpenCodeFile: (relativePath: string, line?: number) => void
  onOpenChangeDiff?: (sessionId: string, partId: string, filePath: string) => void
  onOpenDiffModal?: () => void
  onOpenEditorModal?: () => void
}

export function WorkspaceCenterPane({
  project,
  chat,
  agent,
  featureAgentConfig,
  isChatActive,
  leftCollapsed,
  rightCollapsed,
  onExpandLeft,
  onExpandRight,
  onSelectAgent,
  onSetChatFeatureAgent,
  onGoStarter,
  onGoSettings,
  onOpenCodeFile,
  onOpenChangeDiff,
  onOpenDiffModal,
  onOpenEditorModal
}: WorkspaceCenterPaneProps): React.JSX.Element {
  return (
    <section className="workspace-center" aria-label="AI Pilot chat">
      <div className="workspace-center__body">
        <ChatView
          chat={chat}
          activeProject={project}
          agent={agent}
          featureAgentConfig={featureAgentConfig}
          isActive={isChatActive}
          leftCollapsed={leftCollapsed}
          rightCollapsed={rightCollapsed}
          onExpandLeft={onExpandLeft}
          onExpandRight={onExpandRight}
          onSelectAgent={onSelectAgent}
          onSetFeatureAgent={onSetChatFeatureAgent}
          onGoProjects={onGoStarter}
          onGoSettings={onGoSettings}
          onOpenCodeFile={onOpenCodeFile}
          onOpenChangeDiff={onOpenChangeDiff}
          onOpenDiffModal={onOpenDiffModal}
          onOpenEditorModal={onOpenEditorModal}
        />
      </div>
      {chat.activeToolModal !== null && project && project.exists ? (
        <ChatToolsDialog
          chat={chat}
          activeProject={project}
          onOpenCodeFile={onOpenCodeFile}
        />
      ) : null}
    </section>
  )
}
