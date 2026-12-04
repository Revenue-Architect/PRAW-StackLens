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
        <li><strong>Work ChatGPT counts for you.</strong> If you let ChatGPT look in one of your apps or files for the audit, it sends us the names of stages, tasks and automations, how often they happen, how long they take or wait, and a short description of how the work is done. It is told not to send customer names, record contents or message text. We do not get access to the app or a copy of the file.</li>
        <li><strong>Sources you connect.</strong> Only the ones you choose. We keep the names of apps, pipelines, stages, queues and automations, with counts, timings and dates. From a mailbox, calendar or drive we read headers, titles and other metadata, and keep sender domains, receipt counts, recurring meeting titles and tracker file names. From accounting software we keep software vendors and bill timings. From an organization-wide scan we keep which apps are in use, by how many people and in which departments.</li>
        <li><strong>Files you upload.</strong> From an automation history CSV we keep automation names, run and failure counts, and the last run date. The file is deleted once it is read.</li>
        <li><strong>Access tokens.</strong> The tokens that let us read a connected source, encrypted.</li>
        <li><strong>Server logs.</strong> IP address, time, page address and browser type.</li>
      </ul>
      <p>We do not keep email bodies, message text, documents, or the customer records in your CRM or helpdesk. Please do not send payment card numbers, health information, government IDs, passwords or API keys.</p>

      <h2>How we use it</h2>
      <p>To sign you in, run your audit, show the results to you and your workspace, answer support requests, and keep the service secure. We do not sell your data, use it for advertising, or train AI models on it.</p>

      <h2>Who receives it</h2>
      <ul>
        <li><strong>OpenAI.</strong> Results you ask for are returned to ChatGPT and handled under your agreement with OpenAI.</li>
        <li><strong>Your workspace.</strong> Members see the shared audit. Evidence from a personal mailbox, calendar or drive is combined into it without the underlying messages.</li>
        <li><strong>Our sign-in provider,</strong> which checks your login.</li>
        <li><strong>The services you connect,</strong> which receive our read requests.</li>
        <li><strong>Authorities,</strong> when the law requires it.</li>
      </ul>
      <p>Data obtained from Google is used only to provide the audit features you see, following the <a className="underline" href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements.</p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Account and audit data: until you ask us to delete it. We delete it within 30 days of your request, including from backups.</li>
        <li>Uploaded files: deleted as soon as they are read.</li>
        <li>Server logs: up to 11 weeks.</li>
        <li>Browser sign-in: 12 hours.</li>
      </ul>

      <h2>Your choices</h2>
      <p>You choose which sources to connect, and can remove StackLens from any of them in that service’s own settings. To see, correct, export or delete your data, email <Mail />. If you are unhappy with our answer, you can contact the Office of the Privacy Commissioner of Canada or your local regulator.</p>

      <h2>Storage and cookies</h2>
      <p>Data is stored in Canada. This site uses only the cookies needed to sign you in.</p>

      <h2>Changes</h2>
      <p>We will update this page and its date when the policy changes. Questions go to <Mail />.</p>
    </Doc>
  );
}
