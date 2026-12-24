import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5): "The review bot's level is inflated by parts of words. ... Change: match whole words of the
// path, split at separators and capitals, and also join neighbouring words so SignIn, signin and sign-in all still match.
// 'hook' counts for git, webhook and agent hook files, not for a React hooks folder or a use*.ts file. 'api' counts for
// controllers, endpoints, route files and contract files, not for the name of a project folder. 'session' and 'token'
// count beside an auth word, or in a server or auth folder. ... anything not sure stays full." This replaces the
// 2026-12-16 rule (family 43), plain substrings of the whole path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, cleanRoots } from './v16-fixture.mjs';
import { levelOf, pickLevel, RISKY_NAMES } from '../scripts/review-level.mjs';

test.after(cleanRoots);

// The names alone: size-check found nothing, one line changed.
const byName = (...names) => pickLevel({ files: names.map((name) => ({ name, lines: 1 })), size: { size: 'tiny', signals: {} } });
const wrong = (paths, level) => paths.filter((p) => byName(p).level !== level).map((p) => `${p}: ${byName(p).why}`);
const allSmall = (paths) => assert.deepEqual(wrong(paths, 'small'), []);
const allFull = (paths) => assert.deepEqual(wrong(paths, 'full'), []);

// The owner's named examples, as a real one-line comment change in a repository, sized by size-check too.
const OWNER_SMALL = ['Acme.Api/Helpers/DateHelper.cs', 'src/hooks/useDebounce.ts', 'src/features/sessions/SessionCard.tsx', 'src/features/capitals/Capital.tsx', 'src/components/AuthorCard.tsx', 'src/lib/tokenizer.ts'];
for (const file of OWNER_SMALL) {
  test(`a one-line comment change in ${file} is a small review`, () => {
    const code = file.endsWith('.cs') ? 'public class DateHelper {\n}\n' : 'export const a = 1;\n';
    const r = makeRepo('words-small', { [file]: code });
    const l = levelOf(r.repo, r.first, r.write({ [file]: `// a note\n${code}` }));
    assert.equal(l.level, 'small', l.why);
  });
}

test('the owner\'s real risks stay full, as a one-line comment change', () => {
  for (const file of ['src/SignIn.cs', 'src/AuthService.cs', 'src/JwtOptions.cs', 'src/PaymentController.cs', 'src/RolePolicy.cs', 'db/Migrations/20261222_AddUser.cs', 'config/appsettings.Production.json', 'hooks/stop-gate.js']) {
    const r = makeRepo('words-full', { [file]: 'x\n' });
    const l = levelOf(r.repo, r.first, r.write({ [file]: '// a note\nx\n' }));
    assert.equal(l.level, 'full', `${file}: ${l.why}`);
    assert.match(l.why, /touches a risky area: /);
  }
});

test('neighbouring words of one name are joined: SignIn, signin, sign-in and sign_in all match', () => {
  allFull(['src/SignIn.tsx', 'src/signin.tsx', 'src/sign-in.tsx', 'src/sign_in.tsx', 'src/Sign-Up.tsx', 'src/log-in.tsx', 'src/log-out.tsx', 'src/check-out.tsx', 'src/pass-word.tsx', 'src/end-point.ts', 'src/graph-ql.ts', 'src/open-api.ts', 'src/web-hooks/list.tsx', 'src/openid.ts']);
});

test('letters that only meet across two words, or across two folders, are no risky word', () => {
  allSmall(['src/ClassOption.tsx', 'src/BlogIndex.tsx', 'src/MapItem.tsx', 'src/DesignInput.tsx', 'src/HotPink.tsx', 'src/TypeMap.ts', 'src/LogOutput.ts', 'src/CheckOutput.ts', 'src/list/step12.ts', 'src/Step2Factory.ts', 'src/app/settings/page.tsx']);
});

test('a plain word that only holds an entry\'s letters is no risky word', () => {
  allSmall(['src/authors/AuthorList.tsx', 'src/LessonCard.tsx', 'src/lessons/list.ts', 'src/ImageProcessor.cs', 'src/keyboard.ts', 'src/payload.ts', 'src/concurrency.ts', 'src/GuardianCard.tsx', 'src/secretary.ts', 'src/prototype.ts', 'src/certain.ts', 'src/envelope.ts', 'src/capitalize.ts', 'src/disclaimer.tsx', 'src/immigration.ts', 'src/striped.css']);
});

test('a word near a plain one that can be a real risk stays full', () => {
  allFull(['src/authority.ts', 'src/authorize.ts', 'src/environment.ts', 'src/HttpContextAccessor.cs', 'src/protocol.ts', 'src/tokenization.ts', 'src/signing.ts', 'src/safeguard.ts', 'src/AuthorAuth.ts', 'src/capitalapi.ts']);
});

test('every entry of RISKY_NAMES stays full in its common forms', () => {
  // The entry's own word, and the forms people write.
  const forms = {
    auth: 'Auth auths oauth OAuth oauth2 OAuth2Client auth0 authn authz authorize authorized authorization Authenticated authenticating unauthorized authservice AUTH OAUTHclient',
    login: 'Login logins loginpage userlogin LoginForm LogIn', logout: 'Logout logouts LogOut logoutbutton',
    signin: 'SignIn signin signins SignInAsync signinpage', signup: 'SignUp signup signups', oidc: 'Oidc OIDCs oidcclient OIDCconfig', openid: 'OpenId openid OpenIDConnect openidconnect',
    saml: 'Saml saml2 SAMLresponse', jwt: 'Jwt jwts JWTs jwtBearer JWTconfig JwtToken jwtutil', passw: 'Password passwords passwordless passwd PassWord resetpassword', password: 'Password',
    identity: 'Identity identityserver UserIdentity', session: 'UserSession usersession usersessions sessionstore SessionStore SessionService', credential: 'Credential credentials usercredentials',
    token: 'AccessToken accesstoken refreshToken RefreshTokens csrf-token tokenstore TokenService', sso: 'Sso sso SSOLogin SSOpage ssoclient', mfa: 'Mfa mfa MFAs mfacode', otp: 'Otp otps OTPs OTPcode otpcode', '2fa': '2fa 2FA Enable2FA 2FAcode my2fa 2fapage',
    pay: 'Pay payment payments paid-payer paying payout paypal PayPal paymentcontroller', billing: 'Billing billings userbilling', invoice: 'Invoice invoices invoiced', invoicing: 'Invoicing invoicing', checkout: 'Checkout checkouts CheckOut', refund: 'Refund refunds refunded', wallet: 'Wallet wallets',
    stripe: 'Stripe stripeclient', pric: 'Price prices priced pricing pricelist', subscription: 'Subscription subscriptions', ledger: 'Ledger ledgers', currency: 'Currency currencycode', money: 'Money moneyformat', charge: 'Charge charges charged recharge',
    permission: 'Permission permissions userpermission rolesAndPermissions', polic: 'Policy policies rolepolicy', rbac: 'Rbac RBAC rbacrules', tenant: 'Tenant tenants multitenant', privilege: 'Privilege privileges privileged', acl: 'Acl ACLs acls ACLrule',
    role: 'Role roles userrole RolePolicy', claim: 'Claim claims claimed', access: 'Access accessed accesslist', guard: 'Guard guards guarded authguard RouteGuard', grant: 'Grant grants granted', hook: 'Hook hooks webhook webhooks WebHook githook pre-commit-hook', webhook: 'Webhook web-hook',
    secret: 'Secret secrets clientsecret', vault: 'Vault vaults keyvault', key: 'Key keys apikey apiKey ApiKeys keystore privatekey', cert: 'Cert certs certificate certificates', env: 'Env env envs environment', pem: 'Pem pem', pfx: 'Pfx', p12: 'P12 p12', jks: 'Jks', crt: 'Crt',
    appsettings: 'Appsettings AppSettings app-settings',
    migrat: 'Migration migrations migrate migrated migrator', flyway: 'Flyway', liquibase: 'Liquibase', alembic: 'Alembic', schema: 'Schema schemas userschema', modelsnapshot: 'ModelSnapshot AppModelSnapshot',
    contract: 'Contract contracts usercontract', openapi: 'OpenApi openapi', swagger: 'Swagger swaggerdoc', graphql: 'GraphQL graphql', gql: 'Gql gql', controller: 'Controller controllers paymentcontroller', endpoint: 'Endpoint endpoints EndPoint',
    api: 'Api api apis APIs userapi webapi UserApi APIclient', dto: 'Dto dtos DTOs DTOmapper userdto', proto: 'Proto protobuf', upload: 'Upload uploads uploaded uploading fileupload FileUpload',
  };
  const literal = { '.sql': ['db/seed.sql', 'db/seed.sql.txt'], 'web.config': ['Web.config', 'site/web.config'] };
  const entries = Object.values(RISKY_NAMES).flat();
  assert.deepEqual(entries.filter((e) => !forms[e] && !literal[e]), [], 'every entry has its forms here');
  for (const e of entries) allFull(literal[e] || forms[e].split(' ').flatMap((w) => [`src/${w}.cs`, `src/${w}/List.cs`]));
  allFull(['certs/site.pem', 'certs/site.key', 'certs/site.p12', 'certs/site.pfx', 'certs/site.jks', 'certs/site.crt', '.env', '.env.local', 'a/user.proto', 'a/user.gql']);
});

test('hook: git, webhook and agent hooks are full; a use* file and a page\'s hooks folder are small', () => {
  allFull(['hooks/pre-commit', 'hooks/stop-gate.js', '.husky/hooks/run.js', '.claude/hooks/use-lint.js', 'src/git-hooks/useList.ts', 'src/webhooks/useList.ts', 'src/hooks/useAuth.ts', 'src/hooks/log.ts', 'src/hooks.server.ts', 'src/hooks/useful.ts', 'server/hooks/useList.ts', 'src/stop-hook.js']);
  allSmall(['src/hooks/useDebounce.ts', 'src/hooks/use-debounce.ts', 'src/hooks/useDebounce.test.ts', 'src/features/list/hooks/types.ts', 'src/hooks/List.tsx', 'Acme.Api/ClientApp/src/hooks/useDebounce.ts']);
});

test('api: controllers, endpoints, route and contract files are full; a project folder\'s name is not', () => {
  allFull(['Acme.Api/Controllers/DateController.cs', 'Acme.Api/Endpoints/Dates.cs', 'Acme.Api/Routes/Dates.cs', 'Acme.Api/Contracts/Dates.cs', 'Acme.Api/dates.yaml', 'Acme.Api/Handlers/GetDates.cs', 'apps/api/src/routes.ts', 'apps/api/src/router/post.ts', 'src/api/dates.ts', 'api/dates.ts', 'pages/api/dates.ts', 'src/date-api/calls.ts', 'api-spec/dates.txt', 'src/dateApi.ts', 'Acme.Api/Api/Dates.cs']);
  allSmall(['Acme.Api/Helpers/DateHelper.cs', 'src/Acme.Api.Core/Helpers/DateHelper.cs', 'backend/Acme.API/Helpers/DateHelper.cs', 'shop-api/src/dates.ts', 'apps/api/src/dates.ts', 'apps/shop-api/src/dates.ts']);
});

test('session and token: beside a sign-in word, or in a server or auth folder, or not sure, is full', () => {
  allFull(['src/features/x/UserSession.tsx', 'src/features/x/RefreshToken.tsx', 'src/features/x/SessionProvider.tsx', 'src/features/x/session-timeout.ts', 'src/features/x/useSession.ts', 'src/features/session.ts', 'src/lib/session.ts', 'src/lib/tokens.ts', 'server/SessionCard.tsx', 'src/auth/SessionCard.tsx', 'src/security/TokenList.tsx', 'pages/api/SessionCard.tsx', 'src/Sessions/SessionList.cs', 'src/session/list.py', 'src/features/x/usersession.tsx']);
  allSmall(['src/features/sessions/SessionCard.tsx', 'src/features/sessions/sessionDates.ts', 'src/app/sessions/page.tsx', 'src/theme/tokenColors.ts', 'src/widgets/TokenBadge.vue']);
});

test('both names of a moved file count, and one risky file among plain ones is full and named', () => {
  allSmall(['src/AuthorCard.tsx']);
  const l = byName('src/AuthorCard.tsx', 'src/LoginCard.tsx');
  assert.equal(l.level, 'full');
  assert.match(l.why, /touches a risky area: auth \(src\/LoginCard\.tsx\)$/, 'the plain file is not named as a risk');
  const r = makeRepo('words-moved', { 'src/LoginCard.tsx': 'export const a = 1;\nexport const b = 2;\n' });
  assert.equal(levelOf(r.repo, r.first, r.write({ 'src/LoginCard.tsx': null, 'src/Card.tsx': 'export const other = "x";\n' })).level, 'full');
});
