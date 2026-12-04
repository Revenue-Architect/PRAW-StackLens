import type { Metadata } from 'next';
import { Doc, Mail, PUBLISHER } from '../doc';

export const metadata: Metadata = { title: 'Support · StackLens' };

export default function Support() {
  return (
    <Doc title="Support">
      <p>Email <Mail /> and {PUBLISHER} will reply. Include what you asked ChatGPT and what happened. Never send passwords or API keys.</p>
      <h2>Connect or disconnect an app</h2>
      <p>StackLens never connects to your other apps. ChatGPT reads them through its own connections, which you turn on and off in ChatGPT’s settings. You can disconnect StackLens there too.</p>
      <h2>Delete your data</h2>
      <p>Email <Mail /> from the address you sign in with. Say whether to delete your account or the whole business workspace. Only the workspace owner can ask for the second.</p>
    </Doc>
  );
}
