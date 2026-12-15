# Hosted ERP and Framework

Use separate database volumes, service credentials and blob roots for ERP. Set ERP_DIRECTORY_URL only on the ERP backend to use the Framework directory. Without it, ERP uses its own directory. Use the same trusted OIDC issuer and audience when co-hosting. Never give the ERP application account write access to the Framework database.

The directory role must be non-superuser, NOBYPASSRLS, with default_transaction_read_only on, CONNECT and schema USAGE. Allow SELECT only on ovf.organization_session, ovf.identity_membership, ovf.tenant_user, ovf.account_name and ovf.platform_record. Add a restrictive SELECT policy for this role on platform_record limiting kind to role, org_structure and data_scope. Preserve FORCE RLS. The regular ERP database connection handles documents, shares, audit and ledger records.

On the same HTTPS origin, serve the ERP web build at /erp/ and the Framework at /. Enable both with the meta tag <meta name="openviet-erp" content="hosted">. Publish both sets of hashed assets under /assets/. Forward /erp/api/ to the ERP service at /api/, except global account, organization, invitation, administrator directory, AI, chat and Cloud endpoints which must resolve to their original Framework routes. Keep the login adapter and identity provider on the Framework origin. Keep each tenant's directory and company permissions separate.

To verify, log into a dedicated test organization in Framework, open ERP, select a different company, reload, verify the company and account appearance, then revoke the session in Framework. A subsequent ERP request with that session must be unauthorized. Test new releases against disposable databases before publishing.
