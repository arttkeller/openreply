import type { Metadata } from "next";
import LegalShell from "@/components/legal-shell";

export const metadata: Metadata = {
  title: "Privacy Policy - OpenReply",
  description:
    "How OpenReply handles Instagram account data, webhook payloads, billing data, and customer campaign information.",
};

export default function PrivacyPage() {
  return (
    <LegalShell
      title="Privacy Policy"
      description="OpenReply helps businesses send Meta-compliant private replies when people comment on connected Instagram posts or reels."
      updatedAt="December 25, 2026"
    >
      <section>
        <h2 className="text-xl font-bold text-white">Data We Collect</h2>
        <p className="mt-3">
          We collect account email addresses for authentication, workspace and
          billing metadata, connected Instagram account identifiers, encrypted
          Instagram access tokens, campaign settings, webhook payloads,
          comments needed to process campaigns, delivery logs, operational
          diagnostics, and, when a workspace sets up revenue tracking, the
          signups and payments described below.
        </p>
        <p className="mt-3">
          When someone opens a link sent by a campaign, we record the date, the
          post it came from, the browser, the page it was opened from, and coded
          forms of the recipient and of the IP address. We use this only to
          count the clicks of each post and campaign.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-bold text-white">How We Use Data</h2>
        <p className="mt-3">
          We use this data to authenticate users, connect Instagram
          integrations, match comment keywords, send private replies through the
          official Meta APIs, prevent duplicate sends, troubleshoot failures,
          and protect the service.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-bold text-white">Instagram And Meta Data</h2>
        <p className="mt-3">
          OpenReply does not ask for Instagram passwords, scrape Instagram, or
          use browser automation. Instagram tokens are encrypted at rest and are
          used only to perform actions authorized by the connected business
          account.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-bold text-white">Signups And Payments</h2>
        <p className="mt-3">
          A workspace can connect its own site and its Stripe account. The site
          then sends the account id, name, email and date of each signup, with
          the campaign parameters of the links that brought the person. Stripe
          sends the invoices, refunds and disputes of the products the workspace
          chose, with the name and email of the buyer. OpenReply uses this only
          to show the workspace which post, ad or link brought each signup and
          sale. It does not receive full card numbers, and it does not link a
          sale to the Instagram username of the buyer. For other products of the
          same Stripe account it keeps only ids, such as those of the invoice,
          the payment and the refund, and nothing about the person.
          A workspace can also choose another tool, such as a CRM or an
          automation service, to receive each signup, meeting, payment, refund
          and dispute from OpenReply, with the account id, name and email of the
          person and where they came from. That tool then keeps its own copy,
          under the responsibility of the workspace.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-bold text-white">Arrivals On A Site</h2>
        <p className="mt-3">
          A workspace can also install a script on its own site. For each
          arrival, the script sends the page, the campaign parameters of the
          link and the domain the person came from. OpenReply keeps these with
          the day, without the time and without any identifier, and the script
          stores nothing in the browser. The IP address is used, in a coded
          form, for about one minute to stop abuse, and is not kept with the
          arrival.
        </p>
        <p className="mt-3">
          If the site asks and the person accepts, the script keeps a random
          code in a cookie of the site for up to 12 months. OpenReply then keeps
          each arrival with that code and with the time. If the person creates
          an account, the site sends the code with the signup, and the workspace
          sees those arrivals in the journey of the contact. When the person
          changes their mind on the site, the cookie is deleted and the arrivals
          and the contact lose the code.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-bold text-white">Subprocessors</h2>
        <p className="mt-3">
          The production service may use hosting, database, Redis queue, email,
          and observability providers such as Vercel, Railway, PostgreSQL,
          Redis, and Resend. These providers process data only as needed to run
          the service.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-bold text-white">Retention And Deletion</h2>
        <p className="mt-3">
          Customers can disconnect Instagram from settings, which removes the
          stored Instagram connection and stops campaigns. For account or data
          deletion, follow the Data Deletion page linked from the footer.
        </p>
        <p className="mt-3">
          Signups and payments are kept until the workspace is deleted. A person
          can ask the business they bought from to be removed. Their name and
          email are then deleted, and the sale stays in the totals without them.
          Only the account id is kept, so that a later notice does not bring the
          person back.
        </p>
        <p className="mt-3">
          Raw notices received from Instagram are deleted after 90 days. After
          12 months, a click on a link loses the codes that tie it to a person
          and to an internet connection. It still counts for the post. The
          arrivals on a site are kept until the workspace is deleted. After 12
          months, the ones of a person who accepted being recognized lose the
          code and the time, and do not say who came.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-bold text-white">Contact</h2>
        <p className="mt-3">
          For privacy questions, contact the repository owner through GitHub or
          the support email configured for the hosted OpenReply service.
        </p>
      </section>
    </LegalShell>
  );
}
