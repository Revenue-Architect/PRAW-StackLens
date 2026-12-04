import type { Metadata } from 'next';
import { Doc, Mail, PUBLISHER } from '../doc';

export const metadata: Metadata = { title: 'Support · StackLens' };

export default function Support() {
  return (
    <Doc title="Support">
      <p>Email <Mail /> and {PUBLISHER} will reply. Include what you asked ChatGPT and what happened. Never send passwords or API keys.</p>
      <h2>Disconnect a source</h2>
      <p>Remove StackLens from the connected apps page of the service you connected, such as Google or Microsoft. StackLens can no longer read from it after that.</p>
      <h2>Delete your data</h2>
      <p>Email <Mail /> from the address you sign in with. Say whether to delete your account or the whole business workspace. Only the workspace owner can ask for the second.</p>
      <h2>A source will not connect</h2>
      <p>Connect links expire after 30 minutes and upload links after 15. Ask StackLens in ChatGPT for a new one.</p>
    </Doc>
  );
}
