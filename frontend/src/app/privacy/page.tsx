import { LegalPage } from '@/components/LegalPage';
import { LEGAL_CONTACT_EMAIL } from '@/lib/legal';

export const metadata = {
  title: 'Privacy policy',
  description: 'The data that Switchyard collects and how Switchyard uses it.',
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy">
      <p>
        This policy tells you which data Switchyard collects, why Switchyard collects it and what you can do
        about it. It applies to the Switchyard web application.
      </p>

      <h2>Data that we collect when you sign in</h2>
      <p>You can sign in with GitHub, with Google or with a code that we send to your email address.</p>
      <ul>
        <li>
          <strong>GitHub or Google.</strong> The provider sends us your name, your email address and the
          address of your profile picture. We do not receive your password. We do not get access to your
          repositories, your files, your contacts or your mailbox.
        </li>
        <li>
          <strong>Email code.</strong> You give us your email address. We send a sign-in code to that
          address. The code is valid for 10 minutes.
        </li>
      </ul>

      <h2>Data that we collect when you use the application</h2>
      <ul>
        <li>The workspaces, workflows, variables and run records that you make.</li>
        <li>The API keys that you add for model providers. We encrypt these keys before we store them.</li>
        <li>An audit log of the actions in each workspace. Each record shows the action, the time and the member.</li>
      </ul>

      <h2>How we use your data</h2>
      <ul>
        <li>To identify you and to keep you signed in.</li>
        <li>To show your name and your email address to the other members of your workspaces.</li>
        <li>To send the sign-in code that you ask for.</li>
        <li>To operate the application and to keep it secure.</li>
      </ul>
      <p>We do not use your data for advertisements. We do not sell your data.</p>

      <h2>Where we keep your data</h2>
      <p>
        We keep your name, your email address and your workspace data in a Postgres database at Neon. We do
        not keep your profile picture in the database. The address of the picture can be in your session
        cookie.
      </p>

      <h2>Cookies</h2>
      <p>
        We use only the cookies that are necessary for sign-in. One cookie keeps your session. One cookie
        keeps a pending email code for a maximum of 10 minutes. We do not use cookies for analytics or for
        advertisements.
      </p>

      <h2>Companies that process data for us</h2>
      <ul>
        <li><strong>Netlify</strong> hosts the application.</li>
        <li><strong>Neon</strong> hosts the database.</li>
        <li><strong>Resend</strong> sends the sign-in emails. Resend receives your email address for this purpose.</li>
        <li><strong>GitHub and Google</strong> confirm your identity when you sign in with them.</li>
        <li>
          <strong>Model providers.</strong> If you add an API key for a model provider, your workflows send
          their prompts and their inputs to that provider.
        </li>
      </ul>
      <p>We do not give your data to other companies, unless the law tells us to do so.</p>

      <h2>How long we keep your data</h2>
      <p>
        We keep your data while you have an account. When you ask us to delete your account, we delete your
        name and your email address. We also delete the workspaces of which you are the only member.
      </p>

      <h2>Your choices</h2>
      <p>
        You can ask us for a copy of your data. You can ask us to correct your data or to delete it. To do
        this, send a message to the address in the Contact section. You can also remove the access of
        Switchyard in your GitHub account settings or in your Google account settings.
      </p>

      <h2>Changes to this policy</h2>
      <p>
        If we change this policy, we will publish the new policy on this page and we will change the date at
        the top.
      </p>

      <h2>Contact</h2>
      <p>
        Send questions about this policy to <a href={`mailto:${LEGAL_CONTACT_EMAIL}`}>{LEGAL_CONTACT_EMAIL}</a>.
      </p>
    </LegalPage>
  );
}
