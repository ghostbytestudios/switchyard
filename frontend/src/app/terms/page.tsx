import { LegalPage } from '@/components/LegalPage';
import { LEGAL_CONTACT_EMAIL } from '@/lib/legal';

export const metadata = {
  title: 'Terms of service',
  description: 'The rules for the use of Switchyard.',
};

export default function TermsPage() {
  return (
    <LegalPage title="Terms of service">
      <p>
        These terms apply to your use of the Switchyard web application. If you use Switchyard, you agree to
        these terms. If you do not agree, do not use Switchyard.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>You sign in with GitHub, with Google or with an email code.</li>
        <li>You are responsible for the actions that occur in your account.</li>
        <li>Keep your sign-in accounts and your sign-in codes secure.</li>
      </ul>

      <h2>Permitted use</h2>
      <p>You can use Switchyard to build, run and monitor workflows. You must not do these things:</p>
      <ul>
        <li>Use Switchyard for an activity that is against the law.</li>
        <li>Try to get access to the data of a workspace of which you are not a member.</li>
        <li>Try to damage the service, or to decrease its performance for other persons.</li>
        <li>Send content that you do not have the right to use.</li>
      </ul>

      <h2>Your content</h2>
      <p>
        You own the workflows and the data that you put in Switchyard. You give us permission to store and
        to process this content, only to operate the service for you.
      </p>

      <h2>Model providers and API keys</h2>
      <p>
        If you add an API key for a model provider, your workflows send data to that provider. The terms and
        the prices of that provider apply. You are responsible for the costs on your key.
      </p>

      <h2>The demo workspace</h2>
      <p>
        All visitors share the data in the demo workspace. Do not put private data in the demo workspace. We
        can erase the demo data at any time.
      </p>

      <h2>Availability</h2>
      <p>
        We supply Switchyard as it is. We do not give a warranty. The service can change, stop or be
        unavailable at any time. Keep a copy of the workflows that are important to you.
      </p>

      <h2>Limit of liability</h2>
      <p>
        To the extent that the law permits, we are not liable for loss of data, loss of profit or indirect
        damage that results from your use of Switchyard.
      </p>

      <h2>End of use</h2>
      <p>
        You can stop your use of Switchyard at any time. You can ask us to delete your account. We can
        suspend or close an account that does not obey these terms.
      </p>

      <h2>Privacy</h2>
      <p>
        The <a href="/privacy">privacy policy</a> tells you how we use your data.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        If we change these terms, we will publish the new terms on this page and we will change the date at
        the top.
      </p>

      <h2>Contact</h2>
      <p>
        Send questions about these terms to <a href={`mailto:${LEGAL_CONTACT_EMAIL}`}>{LEGAL_CONTACT_EMAIL}</a>.
      </p>
    </LegalPage>
  );
}
