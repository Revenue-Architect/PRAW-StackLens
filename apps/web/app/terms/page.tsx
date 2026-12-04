import type { Metadata } from 'next';
import { Doc, Mail, PUBLISHER } from '../doc';

export const metadata: Metadata = { title: 'Terms of service · StackLens' };

export default function Terms() {
  return (
    <Doc title="Terms of service" updated="December 4, 2026">
      <p>These terms are between you and {PUBLISHER}, which runs StackLens. By using StackLens you agree to them. If you use it for a business, you confirm you may accept them for that business.</p>

      <h2>What StackLens does</h2>
      <p>StackLens reads the sources you connect, asks you questions, and returns estimates, recommendations and build specifications. It does not change records in the sources you connect.</p>

      <h2>Your responsibilities</h2>
      <ul>
        <li>Connect only accounts you are allowed to share, and follow the terms of those services.</li>
        <li>Have the authority to run an organization-wide scan before you start one.</li>
        <li>Do not send passwords, API keys, payment card numbers, health information or government IDs.</li>
        <li>Do not try to break, overload or reach other people’s data in the service.</li>
      </ul>

      <h2>Your content</h2>
      <p>Your data and the reports made from it are yours. You let us process them to provide the service, as described in the <a className="underline" href="/privacy">privacy policy</a>.</p>

      <h2>Estimates and recommendations</h2>
      <p>Costs and savings are estimates based on the information available and may be wrong. They are not financial, legal or professional advice. Review and test any automation before you rely on it.</p>

      <h2>Other services</h2>
      <p>ChatGPT and the sources you connect are run by other companies under their own terms. OpenAI does not run or endorse StackLens.</p>

      <h2>Availability</h2>
      <p>StackLens is provided as is, without warranties of any kind, as far as the law allows. We may change or stop it, and may suspend accounts that break these terms. You can stop using it at any time and ask us to delete your data.</p>

      <h2>Liability</h2>
      <p>As far as the law allows, {PUBLISHER} is not liable for indirect or consequential losses, or for lost profits, revenue or data. Nothing here limits liability that cannot be limited by law.</p>

      <h2>Law</h2>
      <p>These terms are governed by the laws of Ontario and the federal laws of Canada that apply there.</p>

      <h2>Contact</h2>
      <p>Email <Mail />.</p>
    </Doc>
  );
}
