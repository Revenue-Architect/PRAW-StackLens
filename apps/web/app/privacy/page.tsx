import type { Metadata } from 'next';
import { Doc, Mail, PUBLISHER } from '../doc';

export const metadata: Metadata = { title: 'Privacy policy · StackLens' };

export default function Privacy() {
  return (
    <Doc title="Privacy policy" updated="December 4, 2026">
      <p>StackLens is run by {PUBLISHER} in Canada. It maps the software and processes a business uses, estimates what each workflow costs, and recommends what to automate. This policy covers the StackLens plugin for ChatGPT and this website.</p>

      <h2>What we collect</h2>
      <ul>
        <li><strong>Account.</strong> Your name, email address and the ID your sign-in provider gives us.</li>
        <li><strong>Workspace.</strong> Your business name, and each member’s name, role and department. Staff hourly rates if you enter them.</li>
        <li><strong>What you tell the audit.</strong> Your interview answers, and the business facts ChatGPT passes on for you: your role, the tools you use, recurring work and constraints. We do not receive your ChatGPT conversations.</li>
        <li><strong>Work ChatGPT counts for you.</strong> If you let ChatGPT look in one of your apps or files for the audit, through its own connections, it sends us the names of stages, tasks and automations, how often they happen, how long they take or wait, and a short description of how the work is done. It is told not to send customer names, record contents or message text. We do not get access to the app or a copy of the file.</li>
        <li><strong>Server logs.</strong> IP address, time, page address and browser type.</li>
      </ul>
      <p>We do not keep email bodies, message text, documents, or the customer records in your systems. Please do not send payment card numbers, health information, government IDs, passwords or API keys.</p>

      <h2>How we use it</h2>
      <p>To sign you in, run your audit, show the results to you and your workspace, answer support requests, and keep the service secure. We do not sell your data, use it for advertising, or train AI models on it.</p>

      <h2>Who receives it</h2>
      <ul>
        <li><strong>OpenAI.</strong> Results you ask for are returned to ChatGPT and handled under your agreement with OpenAI.</li>
        <li><strong>Your workspace.</strong> Members see the shared audit.</li>
        <li><strong>Our sign-in provider,</strong> which checks your login.</li>
        <li><strong>Authorities,</strong> when the law requires it.</li>
      </ul>

      <h2>How long we keep it</h2>
      <ul>
        <li>Account and audit data: until you ask us to delete it. We delete it within 30 days of your request, including from backups.</li>
        <li>Server logs: up to 11 weeks.</li>
        <li>Browser sign-in: 12 hours.</li>
      </ul>

      <h2>Your choices</h2>
      <p>You choose which apps ChatGPT may read, and can disconnect any of them, or StackLens, in ChatGPT’s settings. To see, correct, export or delete your data, email <Mail />. If you are unhappy with our answer, you can contact the Office of the Privacy Commissioner of Canada or your local regulator.</p>

      <h2>Storage and cookies</h2>
      <p>Data is stored in Canada. This site uses only the cookies needed to sign you in.</p>

      <h2>Changes</h2>
      <p>We will update this page and its date when the policy changes. Questions go to <Mail />.</p>
    </Doc>
  );
}
