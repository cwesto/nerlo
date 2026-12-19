import { useStore, set } from '../lib/store';
import { SettingsModal } from './modals/Settings';
import { OrgSettingsModal } from './modals/OrgSettings';
import { CreateOrgModal, JoinOrgModal, CreateChannelModal, BrowseChannelsModal, NewDMModal, ChannelDetailsModal, InviteModal, CreateGroupModal, ShortcutsModal, ImageModal } from './modals/Misc';
import { AdminModal } from './modals/Admin';
import { UnlockModal, SafetyNumberModal } from './Security';
import { ForwardModal, PollModal, RemindModal } from './modals/MessageModals';

export function Modals() {
  const modal = useStore((s) => s.modal);
  const close = () => set({ modal: null });
  if (!modal) return null;
  switch (modal.kind) {
    case 'settings': return <SettingsModal tab={modal.tab} onClose={close} />;
    case 'org-settings': return <OrgSettingsModal tab={modal.tab} onClose={close} />;
    case 'create-org': return <CreateOrgModal onClose={close} />;
    case 'join-org': return <JoinOrgModal onClose={close} />;
    case 'create-channel': return <CreateChannelModal groupId={modal.groupId ?? null} onClose={close} />;
    case 'browse-channels': return <BrowseChannelsModal onClose={close} />;
    case 'new-dm': return <NewDMModal onClose={close} />;
    case 'channel-details': return <ChannelDetailsModal channelId={modal.channelId} onClose={close} />;
    case 'invite': return <InviteModal onClose={close} />;
    case 'create-group': return <CreateGroupModal onClose={close} />;
    case 'admin': return <AdminModal onClose={close} />;
    case 'shortcuts': return <ShortcutsModal onClose={close} />;
    case 'image': return <ImageModal url={modal.url} name={modal.name} onClose={close} />;
    case 'unlock': return <UnlockModal onClose={close} />;
    case 'safety': return <SafetyNumberModal userId={modal.userId} onClose={close} />;
    case 'forward': return <ForwardModal messageId={modal.messageId} onClose={close} />;
    case 'poll': return <PollModal channelId={modal.channelId} parentId={modal.parentId ?? null} onClose={close} />;
    case 'remind': return <RemindModal messageId={modal.messageId} onClose={close} />;
  }
}
