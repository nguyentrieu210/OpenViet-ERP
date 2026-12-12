-- Disposable GIS staging data. Values are quoted by psql's :'variable' binding.
BEGIN;

INSERT INTO identity.users (id, display_name, status, created_at, updated_at)
VALUES (:'owner_id', 'Staging GIS operator', 'active', now(), now()),
       (:'outsider_id', 'Staging GIS colleague', 'active', now(), now()),
       (:'retained_owner_id', 'Staging GIS retained owner', 'active', now(), now());

INSERT INTO identity.identity_links (id, user_id, issuer, subject, email_verified, created_at)
VALUES (:'owner_link', :'owner_id', :'issuer', :'owner_subject', true, now()),
       (:'outsider_link', :'outsider_id', :'issuer', :'outsider_subject', true, now());

INSERT INTO org.organizations (id, name, slug, status, created_by_actor_type, created_by_actor_id, created_at, updated_at)
VALUES (:'organization_id', 'Survey UAT organization', 'survey-uat', 'active', 'human', :'owner_id', now(), now()),
       (:'other_organization_id', 'Separate UAT organization', 'other-survey-uat', 'active', 'human', :'outsider_id', now(), now());

INSERT INTO org.organization_memberships (id, organization_id, user_id, role, status, created_at, activated_at)
VALUES (:'owner_membership', :'organization_id', :'owner_id', 'owner', 'active', now(), now()),
       (:'outsider_membership', :'other_organization_id', :'outsider_id', 'owner', 'active', now(), now()),
       (:'retained_owner_membership', :'organization_id', :'retained_owner_id', 'owner', 'active', now(), now());

INSERT INTO workspace.projects (id, organization_id, name, slug, status, created_by_actor_type, created_by_actor_id, created_at, updated_at)
VALUES (:'project_id', :'organization_id', :'project_name', 'survey-uat-project', 'active', 'human', :'owner_id', now(), now()),
       (:'other_project_id', :'other_organization_id', 'Separate survey project', 'other-survey-uat-project', 'active', 'human', :'outsider_id', now(), now());

COMMIT;
