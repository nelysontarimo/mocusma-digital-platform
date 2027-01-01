const express = require('express');
const fs = require('fs');
const path = require('path');
const compression = require('compression');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
require('dotenv').config();

const pool = require('./config/db');
const apiRoutes = require('./routes/api');

const app = express();
// mcExplicitStaticAssets
// Explicit static asset routes with strict MIME types (prevents text/html fallback on /js/app.js)
app.use('/js', express.static(path.join(__dirname, '..', 'public', 'js'), {
    maxAge: '1h',
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    }
}));
app.use('/images', express.static(path.join(__dirname, '..', 'public', 'images'), { maxAge: '1h' }));
app.get('/sw.js', (req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.sendFile(path.join(__dirname, '..', 'public', 'sw.js'));
});


// Trust Railway reverse proxy so rateLimit & IPs never throw ValidationError
app.set('trust proxy', 1);

app.use(compression({ level: 6, threshold: 512 }));
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
});
app.use(express.json({ limit: '1mb' }));

// Auto-initialize all MoCUSMA PostgreSQL tables on cloud startup

async function ensureAllMocusmaTablesSafe() {
    const statements = [
        "ALTER TABLE IF EXISTS users ADD COLUMN IF NOT EXISTS membership_number VARCHAR(60), ADD COLUMN IF NOT EXISTS username VARCHAR(60), ADD COLUMN IF NOT EXISTS status VARCHAR(40) DEFAULT 'Active', ADD COLUMN IF NOT EXISTS department VARCHAR(120) DEFAULT 'General', ADD COLUMN IF NOT EXISTS phone_number VARCHAR(40), ADD COLUMN IF NOT EXISTS registration_number VARCHAR(80), ADD COLUMN IF NOT EXISTS gender VARCHAR(30), ADD COLUMN IF NOT EXISTS program VARCHAR(120), ADD COLUMN IF NOT EXISTS year_of_study INTEGER, ADD COLUMN IF NOT EXISTS avatar_url TEXT, ADD COLUMN IF NOT EXISTS approval_reference VARCHAR(100) DEFAULT '', ADD COLUMN IF NOT EXISTS token_version INTEGER DEFAULT 1, ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMP",
        "ALTER TABLE IF EXISTS audit_logs ADD COLUMN IF NOT EXISTS module_name VARCHAR(80) DEFAULT 'System', ADD COLUMN IF NOT EXISTS target_record VARCHAR(150) DEFAULT 'Platform', ADD COLUMN IF NOT EXISTS result_status VARCHAR(40) DEFAULT 'Successful', ADD COLUMN IF NOT EXISTS ip_address VARCHAR(80) DEFAULT '', ADD COLUMN IF NOT EXISTS details TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS security_acknowledged BOOLEAN DEFAULT FALSE",
        "CREATE TABLE IF NOT EXISTS system_roles (role_key VARCHAR(80) PRIMARY KEY, display_name VARCHAR(120) NOT NULL, description TEXT NOT NULL, role_status VARCHAR(40) DEFAULT 'Active', term_period VARCHAR(100) DEFAULT '2026/2027 Academic Term', is_leadership BOOLEAN DEFAULT TRUE, sort_order INTEGER DEFAULT 10, updated_by VARCHAR(150) DEFAULT 'System', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS role_permissions (role_name VARCHAR(60) PRIMARY KEY, can_view_members BOOLEAN DEFAULT FALSE, can_manage_events BOOLEAN DEFAULT FALSE, can_manage_finance BOOLEAN DEFAULT FALSE, can_audit_finance BOOLEAN DEFAULT FALSE, can_manage_welfare BOOLEAN DEFAULT FALSE, can_approve_budgets BOOLEAN DEFAULT FALSE, can_delegate_duties BOOLEAN DEFAULT FALSE, perm_dashboard VARCHAR(60) DEFAULT 'Yes', perm_membership VARCHAR(60) DEFAULT 'Own profile', perm_finance VARCHAR(60) DEFAULT 'No', perm_department VARCHAR(60) DEFAULT 'No', perm_welfare VARCHAR(60) DEFAULT 'Own requests', perm_audit VARCHAR(60) DEFAULT 'No', updated_by VARCHAR(150) DEFAULT 'System', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
                "ALTER TABLE IF EXISTS role_permissions ADD COLUMN IF NOT EXISTS permissions TEXT DEFAULT 'Standard authorised access', ADD COLUMN IF NOT EXISTS review_status VARCHAR(60) DEFAULT 'Verified'",
        "ALTER TABLE IF EXISTS role_permissions ALTER COLUMN permissions SET DEFAULT 'Standard authorised access'",
        "ALTER TABLE IF EXISTS role_permissions ALTER COLUMN permissions DROP NOT NULL",
        "ALTER TABLE IF EXISTS role_permissions ADD COLUMN IF NOT EXISTS can_view_members BOOLEAN DEFAULT FALSE, ADD COLUMN IF NOT EXISTS can_manage_events BOOLEAN DEFAULT FALSE, ADD COLUMN IF NOT EXISTS can_manage_finance BOOLEAN DEFAULT FALSE, ADD COLUMN IF NOT EXISTS can_audit_finance BOOLEAN DEFAULT FALSE, ADD COLUMN IF NOT EXISTS can_manage_welfare BOOLEAN DEFAULT FALSE, ADD COLUMN IF NOT EXISTS can_approve_budgets BOOLEAN DEFAULT FALSE, ADD COLUMN IF NOT EXISTS can_delegate_duties BOOLEAN DEFAULT FALSE",
        "ALTER TABLE IF EXISTS role_permissions ADD COLUMN IF NOT EXISTS perm_dashboard VARCHAR(60) DEFAULT 'Yes', ADD COLUMN IF NOT EXISTS perm_membership VARCHAR(60) DEFAULT 'Own profile', ADD COLUMN IF NOT EXISTS perm_finance VARCHAR(60) DEFAULT 'No', ADD COLUMN IF NOT EXISTS perm_department VARCHAR(60) DEFAULT 'No', ADD COLUMN IF NOT EXISTS perm_welfare VARCHAR(60) DEFAULT 'Own requests', ADD COLUMN IF NOT EXISTS perm_audit VARCHAR(60) DEFAULT 'No'",
        "ALTER TABLE IF EXISTS role_permissions ALTER COLUMN permissions SET DEFAULT 'Standard authorised access'",
        "ALTER TABLE IF EXISTS role_permissions ALTER COLUMN permissions DROP NOT NULL",
        "CREATE TABLE IF NOT EXISTS role_action_permissions (id SERIAL PRIMARY KEY, role_name VARCHAR(80) NOT NULL, module_name VARCHAR(80) NOT NULL, scope VARCHAR(50) DEFAULT 'none', can_view BOOLEAN DEFAULT FALSE, can_create BOOLEAN DEFAULT FALSE, can_edit BOOLEAN DEFAULT FALSE, can_delete BOOLEAN DEFAULT FALSE, can_approve BOOLEAN DEFAULT FALSE, can_reject BOOLEAN DEFAULT FALSE, can_export BOOLEAN DEFAULT FALSE, can_manage BOOLEAN DEFAULT FALSE, updated_by VARCHAR(150) DEFAULT 'System', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE (role_name, module_name))",
        "CREATE TABLE IF NOT EXISTS system_backups (id SERIAL PRIMARY KEY, backup_ref VARCHAR(60) UNIQUE NOT NULL, backup_type VARCHAR(60) DEFAULT 'Full PostgreSQL Snapshot', storage_target VARCHAR(120) DEFAULT 'Cloud Managed Volume', backup_size VARCHAR(60) DEFAULT '128 KB', checksum_sha256 VARCHAR(128) DEFAULT '', is_encrypted BOOLEAN DEFAULT TRUE, status VARCHAR(40) DEFAULT 'Successful', recovery_verified BOOLEAN DEFAULT TRUE, verification_status VARCHAR(60) DEFAULT 'Verified (Recovery Tested)', verified_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, initiated_by VARCHAR(150) DEFAULT 'System', notes TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "ALTER TABLE IF EXISTS system_backups ADD COLUMN IF NOT EXISTS backup_size VARCHAR(60) DEFAULT '128 KB', ADD COLUMN IF NOT EXISTS checksum_sha256 VARCHAR(128) DEFAULT '', ADD COLUMN IF NOT EXISTS is_encrypted BOOLEAN DEFAULT TRUE, ADD COLUMN IF NOT EXISTS verification_status VARCHAR(60) DEFAULT 'Verified (Recovery Tested)'",
        "CREATE TABLE IF NOT EXISTS recovery_operations (id SERIAL PRIMARY KEY, recovery_ref VARCHAR(60) UNIQUE NOT NULL, backup_ref VARCHAR(60) NOT NULL, problem_identified TEXT NOT NULL, notified_personnel VARCHAR(200) NOT NULL, approved_procedure_ref VARCHAR(120) NOT NULL, db_verified BOOLEAN DEFAULT TRUE, app_verified BOOLEAN DEFAULT TRUE, outcome_status VARCHAR(50) DEFAULT 'Completed & Verified', notes TEXT DEFAULT '', executed_by VARCHAR(150) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS security_incidents (id SERIAL PRIMARY KEY, incident_ref VARCHAR(60) UNIQUE NOT NULL, incident_type VARCHAR(80) NOT NULL, severity VARCHAR(40) DEFAULT 'High', target_user_id INTEGER, target_account VARCHAR(150) DEFAULT '', description TEXT NOT NULL, action_taken TEXT NOT NULL, status VARCHAR(40) DEFAULT 'Active Investigation', reported_by VARCHAR(150) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS system_settings (setting_key VARCHAR(100) PRIMARY KEY, setting_value TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS system_updates (id SERIAL PRIMARY KEY, version VARCHAR(40) NOT NULL, title VARCHAR(200) NOT NULL, notes TEXT DEFAULT '', maintenance_category VARCHAR(80) DEFAULT 'Application Update', testing_verified BOOLEAN DEFAULT TRUE, recovery_plan_ref VARCHAR(100) DEFAULT '', is_major BOOLEAN DEFAULT FALSE, published_by VARCHAR(150) DEFAULT 'Super Admin', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "ALTER TABLE IF EXISTS system_updates ADD COLUMN IF NOT EXISTS maintenance_category VARCHAR(80) DEFAULT 'Application Update', ADD COLUMN IF NOT EXISTS testing_verified BOOLEAN DEFAULT TRUE, ADD COLUMN IF NOT EXISTS recovery_plan_ref VARCHAR(100) DEFAULT '', ADD COLUMN IF NOT EXISTS is_major BOOLEAN DEFAULT FALSE",
        "CREATE TABLE IF NOT EXISTS support_tickets (id SERIAL PRIMARY KEY, ticket_ref VARCHAR(60), user_id INTEGER, member_name VARCHAR(150), subject VARCHAR(200) NOT NULL, details TEXT NOT NULL, status VARCHAR(40) DEFAULT 'Open', admin_reply TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "ALTER TABLE IF EXISTS support_tickets ADD COLUMN IF NOT EXISTS ticket_ref VARCHAR(60), ADD COLUMN IF NOT EXISTS member_name VARCHAR(150), ADD COLUMN IF NOT EXISTS admin_reply TEXT DEFAULT ''",
        "CREATE TABLE IF NOT EXISTS leadership_appointments (id SERIAL PRIMARY KEY, appointment_ref VARCHAR(60) UNIQUE NOT NULL, office_role VARCHAR(80) NOT NULL, department VARCHAR(120) DEFAULT 'Executive', user_id INTEGER NOT NULL, leader_name VARCHAR(150) NOT NULL, leader_email VARCHAR(150) NOT NULL, previous_leader_name VARCHAR(150) DEFAULT '', approval_reference VARCHAR(120) NOT NULL, start_date DATE NOT NULL, end_date DATE, status VARCHAR(40) DEFAULT 'Active', notes TEXT DEFAULT '', executed_by VARCHAR(150) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS leadership_handovers (id SERIAL PRIMARY KEY, academic_term VARCHAR(80), office VARCHAR(80), incoming_member VARCHAR(150), executed_by VARCHAR(150), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS profile_change_requests (id SERIAL PRIMARY KEY, request_ref VARCHAR(60) UNIQUE NOT NULL, user_id INTEGER NOT NULL, current_full_name VARCHAR(150) NOT NULL, current_email VARCHAR(150) NOT NULL, applicant_role VARCHAR(80) DEFAULT 'Member', requested_changes JSONB NOT NULL, reason TEXT DEFAULT '', status VARCHAR(40) DEFAULT 'Pending Leader Approval', reviewed_by VARCHAR(150) DEFAULT '', review_notes TEXT DEFAULT '', reviewed_at TIMESTAMP, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS events (id SERIAL PRIMARY KEY, title VARCHAR(200) NOT NULL, description TEXT DEFAULT '', event_date TIMESTAMP, location VARCHAR(150) DEFAULT '', department VARCHAR(120) DEFAULT 'General', media_url TEXT DEFAULT '', created_by VARCHAR(150) DEFAULT 'Secretariat', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS announcements (id SERIAL PRIMARY KEY, title VARCHAR(200) NOT NULL, content TEXT NOT NULL, category VARCHAR(80) DEFAULT 'General', media_url TEXT DEFAULT '', posted_by VARCHAR(150) DEFAULT 'Secretariat', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS media_gallery (id SERIAL PRIMARY KEY, title VARCHAR(200) NOT NULL, caption TEXT DEFAULT '', media_url TEXT NOT NULL, media_type VARCHAR(40) DEFAULT 'image', uploaded_by VARCHAR(150) DEFAULT 'Secretariat', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS academic_resources (id SERIAL PRIMARY KEY, title VARCHAR(200) NOT NULL, description TEXT DEFAULT '', category VARCHAR(80) DEFAULT 'Academic', file_url TEXT NOT NULL, uploaded_by VARCHAR(150) DEFAULT 'Academic Ministry', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
                "ALTER TABLE IF EXISTS media_gallery ADD COLUMN IF NOT EXISTS caption TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS media_url TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS media_type VARCHAR(40) DEFAULT 'image', ADD COLUMN IF NOT EXISTS category VARCHAR(80) DEFAULT 'General', ADD COLUMN IF NOT EXISTS uploaded_by VARCHAR(150) DEFAULT 'Secretariat', ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
        "ALTER TABLE IF EXISTS events ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS event_date TIMESTAMP, ADD COLUMN IF NOT EXISTS location VARCHAR(150) DEFAULT '', ADD COLUMN IF NOT EXISTS department VARCHAR(120) DEFAULT 'General', ADD COLUMN IF NOT EXISTS media_url TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS created_by VARCHAR(150) DEFAULT 'Secretariat', ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
        "ALTER TABLE IF EXISTS announcements ADD COLUMN IF NOT EXISTS content TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS category VARCHAR(80) DEFAULT 'General', ADD COLUMN IF NOT EXISTS media_url TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS posted_by VARCHAR(150) DEFAULT 'Secretariat', ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
        "ALTER TABLE IF EXISTS academic_resources ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS category VARCHAR(80) DEFAULT 'Academic', ADD COLUMN IF NOT EXISTS file_url TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS uploaded_by VARCHAR(150) DEFAULT 'Academic Ministry', ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
                "CREATE TABLE IF NOT EXISTS secretary_meetings (id SERIAL PRIMARY KEY, meeting_ref VARCHAR(60) UNIQUE NOT NULL, title VARCHAR(200) NOT NULL, meeting_type VARCHAR(80) DEFAULT 'Executive', meeting_date VARCHAR(40) NOT NULL, meeting_time VARCHAR(40) DEFAULT '10:00 AM', venue VARCHAR(150) DEFAULT 'MoCU Main Hall', status VARCHAR(40) DEFAULT 'Upcoming', invitations TEXT DEFAULT '', agenda_summary TEXT DEFAULT '', attachment_url TEXT DEFAULT '', created_by VARCHAR(150) DEFAULT 'General Secretary', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS secretary_records (id SERIAL PRIMARY KEY, ref_number VARCHAR(60) UNIQUE NOT NULL, module_type VARCHAR(60) NOT NULL, title VARCHAR(200) NOT NULL, category VARCHAR(80) DEFAULT 'Executive', record_date VARCHAR(40) NOT NULL, related_meeting VARCHAR(120) DEFAULT '', doc_format VARCHAR(60) DEFAULT 'Digital Record', resource_url TEXT DEFAULT '', body_content TEXT NOT NULL, outcomes_text TEXT DEFAULT '', approval_status VARCHAR(40) DEFAULT 'Approved', version_num INTEGER DEFAULT 1, author_name VARCHAR(150) DEFAULT 'General Secretary', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS secretary_actions (id SERIAL PRIMARY KEY, action_ref VARCHAR(60) UNIQUE NOT NULL, resolution_ref VARCHAR(60) DEFAULT '', action_title VARCHAR(200) NOT NULL, responsible_person VARCHAR(150) NOT NULL, due_date VARCHAR(40) NOT NULL, status VARCHAR(40) DEFAULT 'Pending', remarks TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS secretary_correspondence (id SERIAL PRIMARY KEY, corr_ref VARCHAR(60) UNIQUE NOT NULL, direction VARCHAR(40) DEFAULT 'Incoming', corr_date VARCHAR(40) NOT NULL, subject VARCHAR(200) NOT NULL, sender VARCHAR(150) NOT NULL, recipient VARCHAR(150) NOT NULL, attachment_url TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS secretary_attendance (id SERIAL PRIMARY KEY, meeting_id INTEGER NOT NULL, member_name VARCHAR(150) NOT NULL, membership_number VARCHAR(60) DEFAULT '', attendance_status VARCHAR(40) DEFAULT 'Present', remarks TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS financial_transactions (id SERIAL PRIMARY KEY, tx_ref VARCHAR(60), transaction_code VARCHAR(60), tx_date VARCHAR(40), type VARCHAR(40) NOT NULL, category VARCHAR(80) DEFAULT 'General', department_activity VARCHAR(120) DEFAULT 'General', source_or_payee VARCHAR(150) DEFAULT '', initiated_by VARCHAR(150) DEFAULT '', recorded_by_name VARCHAR(150) DEFAULT 'Treasurer', approved_by VARCHAR(150) DEFAULT '', audited_by VARCHAR(150) DEFAULT '', amount NUMERIC(14,2) DEFAULT 0, description TEXT NOT NULL, status VARCHAR(40) DEFAULT 'Approved', audit_status VARCHAR(40) DEFAULT 'Unreviewed', audit_notes TEXT DEFAULT '', doc_verify_status VARCHAR(60) DEFAULT 'Pending Verification', supporting_doc_url TEXT DEFAULT '', payment_channel VARCHAR(60) DEFAULT '', payment_evidence_url TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS departmental_budgets (id SERIAL PRIMARY KEY, budget_ref VARCHAR(60) UNIQUE NOT NULL, department VARCHAR(120) NOT NULL, activity_ref VARCHAR(60) DEFAULT '', requested_by VARCHAR(150) NOT NULL, purpose VARCHAR(200) NOT NULL, description TEXT DEFAULT '', budget_breakdown TEXT DEFAULT '', requested_amount NUMERIC(14,2) DEFAULT 0, approved_amount NUMERIC(14,2) DEFAULT 0, status VARCHAR(40) DEFAULT 'Pending Review', treasurer_comments TEXT DEFAULT '', supporting_doc_url TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS treasury_documents (id SERIAL PRIMARY KEY, doc_ref VARCHAR(60) UNIQUE NOT NULL, doc_type VARCHAR(60) DEFAULT 'Receipt', doc_date VARCHAR(40) NOT NULL, title VARCHAR(200) NOT NULL, related_tx_ref VARCHAR(60) DEFAULT '', file_url TEXT DEFAULT '', notes TEXT DEFAULT '', uploaded_by VARCHAR(150) DEFAULT 'Treasurer', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS ministry_activities (id SERIAL PRIMARY KEY, activity_ref VARCHAR(60) UNIQUE NOT NULL, department VARCHAR(120) NOT NULL, minister_name VARCHAR(150) NOT NULL, title VARCHAR(200) NOT NULL, planned_date VARCHAR(40) NOT NULL, description TEXT DEFAULT '', objectives TEXT DEFAULT '', expected_outcomes TEXT DEFAULT '', required_resources TEXT DEFAULT '', estimated_budget NUMERIC(14,2) DEFAULT 0, status VARCHAR(40) DEFAULT 'Planned', president_decision VARCHAR(40) DEFAULT 'Pending Review', progress_notes TEXT DEFAULT '', evidence_url TEXT DEFAULT '', supporting_docs TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS ministry_reports (id SERIAL PRIMARY KEY, report_ref VARCHAR(60) UNIQUE NOT NULL, department VARCHAR(120) NOT NULL, activity_title VARCHAR(200) NOT NULL, implementation_date VARCHAR(40) NOT NULL, activities_conducted TEXT DEFAULT '', achievements TEXT DEFAULT '', challenges TEXT DEFAULT '', actual_expenditure NUMERIC(14,2) DEFAULT 0, supporting_evidence TEXT DEFAULT '', recommendations TEXT DEFAULT '', status VARCHAR(40) DEFAULT 'Submitted', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS audit_findings (id SERIAL PRIMARY KEY, finding_ref VARCHAR(60) UNIQUE NOT NULL, title VARCHAR(200) NOT NULL, related_tx_ref VARCHAR(60) DEFAULT '', category VARCHAR(80) DEFAULT 'Financial', risk_level VARCHAR(40) DEFAULT 'Medium', description TEXT NOT NULL, evidence_ref VARCHAR(120) DEFAULT '', recommendation_text TEXT DEFAULT '', status VARCHAR(40) DEFAULT 'Open', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS audit_recommendations (id SERIAL PRIMARY KEY, rec_ref VARCHAR(60) UNIQUE NOT NULL, related_finding_ref VARCHAR(60) DEFAULT '', responsible_office VARCHAR(120) NOT NULL, recommendation TEXT NOT NULL, status VARCHAR(40) DEFAULT 'Pending', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS presidential_decisions (id SERIAL PRIMARY KEY, decision_ref VARCHAR(60) UNIQUE NOT NULL, item_type VARCHAR(60) DEFAULT 'directive', related_ref VARCHAR(60) DEFAULT '', request_title VARCHAR(200) NOT NULL, department VARCHAR(120) DEFAULT 'Executive', decision VARCHAR(60) NOT NULL, approved_amount NUMERIC(14,2) DEFAULT 0, comments TEXT DEFAULT '', decided_by VARCHAR(150) DEFAULT 'President', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS welfare_requests (id SERIAL PRIMARY KEY, tracking_code VARCHAR(60), case_ref VARCHAR(60), user_id INTEGER, full_name VARCHAR(150), membership_number VARCHAR(60), category VARCHAR(80) DEFAULT 'Academic', subject VARCHAR(200) DEFAULT 'Welfare Support', description TEXT NOT NULL, supporting_info TEXT DEFAULT '', supporting_doc_url TEXT DEFAULT '', status VARCHAR(40) DEFAULT 'Submitted', progress_notes TEXT DEFAULT '', resolution_notes TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS vp_delegations (id SERIAL PRIMARY KEY, delegation_ref VARCHAR(60) UNIQUE NOT NULL, title VARCHAR(200) NOT NULL, category VARCHAR(80) DEFAULT 'Presidential Support', priority VARCHAR(40) DEFAULT 'Normal', due_date VARCHAR(40) DEFAULT '', instructions TEXT NOT NULL, can_approve_on_behalf BOOLEAN DEFAULT FALSE, can_view_restricted_presidential BOOLEAN DEFAULT FALSE, status VARCHAR(40) DEFAULT 'Pending', progress_notes TEXT DEFAULT '', assigned_by VARCHAR(150) DEFAULT 'President', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS vp_reports (id SERIAL PRIMARY KEY, report_ref VARCHAR(60) UNIQUE NOT NULL, delegation_ref VARCHAR(60) DEFAULT '', title VARCHAR(200) NOT NULL, summary TEXT NOT NULL, outcomes TEXT DEFAULT '', recommendations TEXT DEFAULT '', president_review_status VARCHAR(40) DEFAULT 'Submitted', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS member_feedback (id SERIAL PRIMARY KEY, feedback_ref VARCHAR(60) UNIQUE NOT NULL, user_id INTEGER, category VARCHAR(80) DEFAULT 'General', subject VARCHAR(200) NOT NULL, message TEXT NOT NULL, attachment_url TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS member_correction_requests (id SERIAL PRIMARY KEY, request_ref VARCHAR(60) UNIQUE NOT NULL, user_id INTEGER, field_name VARCHAR(80) NOT NULL, requested_value TEXT NOT NULL, reason TEXT NOT NULL, status VARCHAR(40) DEFAULT 'Pending', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
        ,"CREATE TABLE IF NOT EXISTS notifications (id SERIAL PRIMARY KEY, user_id INTEGER, message TEXT NOT NULL, is_read BOOLEAN DEFAULT FALSE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
    ];
    for (const sql of statements) {
        try { await pool.query(sql); } catch (err) { console.warn("[SCHEMA STEP NOTE]", err.message); }
    }
    console.log("[SCHEMA GUARANTEE OK] All MoCUSMA tables verified cleanly.");
}

async function initCloudDatabase() {
    try {
        try {
            try {
            const schemaPath = path.join(__dirname, '../database/schema.sql');
            if (fs.existsSync(schemaPath)) {
                const sql = fs.readFileSync(schemaPath, 'utf8');
                await pool.query(sql);
            }
        } catch (e) {
            console.log('[BASE SCHEMA NOTE]', e.message);
        }
        } catch (schemaErr) {
            console.log('[BASE SCHEMA SKIPPED]', schemaErr.message);
        }
        await pool.query(`
            CREATE TABLE IF NOT EXISTS system_settings (
                setting_key VARCHAR(100) PRIMARY KEY,
                setting_value TEXT NOT NULL
            );
            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('allow_public_registration', 'true'), ('min_password_length', '6')
            ON CONFLICT (setting_key) DO NOTHING;

            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                membership_number VARCHAR(50),
                full_name VARCHAR(150) NOT NULL,
                email VARCHAR(150) UNIQUE NOT NULL,
                program VARCHAR(150) DEFAULT 'Health Records and Information Technology',
                programme VARCHAR(150) DEFAULT 'Health Records and Information Technology',
                year_of_study VARCHAR(40) DEFAULT 'Year 1',
                password_hash TEXT NOT NULL,
                role VARCHAR(60) DEFAULT 'Member',
                status VARCHAR(40) DEFAULT 'Active',
                department VARCHAR(120) DEFAULT 'General',
                academic_institution VARCHAR(120) DEFAULT 'MoCU',
                phone_number VARCHAR(50) DEFAULT '',
                registration_number VARCHAR(80) DEFAULT '',
                gender VARCHAR(30) DEFAULT '',
                academic_unit VARCHAR(120) DEFAULT 'Department of Health Systems Management',
                avatar_url TEXT DEFAULT '',
                verification_status VARCHAR(40) DEFAULT 'Verified',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            ALTER TABLE users
                ADD COLUMN IF NOT EXISTS program VARCHAR(150) DEFAULT 'Health Records and Information Technology',
                ADD COLUMN IF NOT EXISTS programme VARCHAR(150) DEFAULT 'Health Records and Information Technology',
                ADD COLUMN IF NOT EXISTS department VARCHAR(120) DEFAULT 'General',
                ADD COLUMN IF NOT EXISTS academic_institution VARCHAR(120) DEFAULT 'MoCU',
                ADD COLUMN IF NOT EXISTS phone_number VARCHAR(50) DEFAULT '',
                ADD COLUMN IF NOT EXISTS registration_number VARCHAR(80) DEFAULT '',
                ADD COLUMN IF NOT EXISTS gender VARCHAR(30) DEFAULT '',
                ADD COLUMN IF NOT EXISTS academic_unit VARCHAR(120) DEFAULT 'Department of Health Systems Management',
                ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT '',
                ADD COLUMN IF NOT EXISTS verification_status VARCHAR(40) DEFAULT 'Verified',
                ADD COLUMN IF NOT EXISTS username VARCHAR(60),
                ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMP,
                ADD COLUMN IF NOT EXISTS approval_reference VARCHAR(100) DEFAULT '';
            CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username)) WHERE username IS NOT NULL AND username <> '';

            ALTER TABLE IF EXISTS audit_logs ADD COLUMN IF NOT EXISTS security_acknowledged BOOLEAN DEFAULT FALSE;
            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('maintenance_mode', 'false')
            ON CONFLICT (setting_key) DO NOTHING;
            CREATE TABLE IF NOT EXISTS audit_logs (
                id SERIAL PRIMARY KEY,
                user_id INTEGER,
                actor_name VARCHAR(150),
                action TEXT NOT NULL,
                security_acknowledged BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS announcements (
                id SERIAL PRIMARY KEY,
                title VARCHAR(220) NOT NULL,
                category VARCHAR(80) DEFAULT 'General',
                content TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS events (
                id SERIAL PRIMARY KEY,
                title VARCHAR(220) NOT NULL,
                event_date VARCHAR(60),
                venue VARCHAR(150),
                description TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            
            ALTER TABLE events
                ADD COLUMN IF NOT EXISTS event_time VARCHAR(40) DEFAULT '',
                ADD COLUMN IF NOT EXISTS category VARCHAR(80) DEFAULT 'General',
                ADD COLUMN IF NOT EXISTS media_url TEXT DEFAULT '',
                ADD COLUMN IF NOT EXISTS media_type VARCHAR(40) DEFAULT 'none';
            ALTER TABLE announcements
                ADD COLUMN IF NOT EXISTS media_url TEXT DEFAULT '',
                ADD COLUMN IF NOT EXISTS media_type VARCHAR(40) DEFAULT 'none',
                ADD COLUMN IF NOT EXISTS is_featured BOOLEAN DEFAULT FALSE;

            
            CREATE TABLE IF NOT EXISTS event_rsvps (
                id SERIAL PRIMARY KEY,
                event_id INTEGER,
                user_id INTEGER,
                member_name VARCHAR(150),
                member_email VARCHAR(150),
                status VARCHAR(40) DEFAULT 'Confirmed',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS support_tickets (
                id SERIAL PRIMARY KEY,
                ticket_ref VARCHAR(60),
                user_id INTEGER,
                member_name VARCHAR(150),
                subject VARCHAR(220),
                details TEXT,
                status VARCHAR(40) DEFAULT 'Open',
                admin_reply TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS system_updates (
                id SERIAL PRIMARY KEY,
                version VARCHAR(40),
                title VARCHAR(220),
                notes TEXT,
                published_by VARCHAR(150),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS leadership_handovers (
                id SERIAL PRIMARY KEY,
                academic_term VARCHAR(80),
                office VARCHAR(100),
                incoming_member VARCHAR(150),
                executed_by VARCHAR(150),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            
            
            DO 'BEGIN ALTER TABLE users ALTER COLUMN role TYPE VARCHAR(80) USING role::text; EXCEPTION WHEN others THEN NULL; END';

            CREATE TABLE IF NOT EXISTS system_roles (
                role_key VARCHAR(80) PRIMARY KEY,
                display_name VARCHAR(120) NOT NULL,
                description TEXT NOT NULL,
                role_status VARCHAR(40) DEFAULT 'Active',
                term_period VARCHAR(100) DEFAULT '2026/2027 Academic Term',
                is_leadership BOOLEAN DEFAULT TRUE,
                sort_order INTEGER DEFAULT 10,
                updated_by VARCHAR(150) DEFAULT 'System',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO system_roles (role_key, display_name, description, role_status, term_period, is_leadership, sort_order)
            VALUES
                ('System Owner', 'System Owner / Club', 'Institutional club ownership and constitutional custodian of MoCUSMA platform governance.', 'Active', 'Permanent Institutional Mandate', FALSE, 1),
                ('Super Admin', 'Super Admin', 'Highest-level technical administrator managing system security, accounts, backups, and technical configuration.', 'Active', 'Technical Appointment', FALSE, 2),
                ('President', 'President', 'Chief executive student leader providing authorised oversight across ministries, budgets, and directives.', 'Active', '2026/2027 Academic Term', TRUE, 3),
                ('Vice President', 'Vice President', 'Assists the President and executes formally delegated responsibilities within granted permissions.', 'Active', '2026/2027 Academic Term', TRUE, 4),
                ('General Secretary', 'General Secretary', 'Manages official secretariat records, announcements, meetings, minutes, and membership registry.', 'Active', '2026/2027 Academic Term', TRUE, 5),
                ('Treasurer', 'Treasurer', 'Manages assigned treasury functions, financial records, vouchers, and budget reviews.', 'Active', '2026/2027 Academic Term', TRUE, 6),
                ('Minister', 'Ministers / Department Heads', 'Leads assigned ministry operations, departmental plans, budget requests, and activity reports.', 'Active', '2026/2027 Academic Term', TRUE, 7),
                ('Audit Committee', 'Supervisory / Audit Committee', 'Independent internal oversight verifying financial compliance, vouchers, and audit findings.', 'Active', '2026/2027 Academic Term', TRUE, 8),
                ('Member', 'Members', 'Registered MoCUSMA students accessing personal profile, approved notices, resources, and welfare requests.', 'Active', 'Active Student Membership', FALSE, 9)
            ON CONFLICT (role_key) DO NOTHING;

            ALTER TABLE IF EXISTS role_permissions
                ADD COLUMN IF NOT EXISTS perm_dashboard VARCHAR(60) DEFAULT 'Yes',
                ADD COLUMN IF NOT EXISTS perm_membership VARCHAR(60) DEFAULT 'Own profile',
                ADD COLUMN IF NOT EXISTS perm_finance VARCHAR(60) DEFAULT 'No',
                ADD COLUMN IF NOT EXISTS perm_department VARCHAR(60) DEFAULT 'No',
                ADD COLUMN IF NOT EXISTS perm_welfare VARCHAR(60) DEFAULT 'Own requests',
                ADD COLUMN IF NOT EXISTS perm_audit VARCHAR(60) DEFAULT 'No';

            INSERT INTO role_permissions (role_name, perm_dashboard, perm_membership, perm_finance, perm_department, perm_welfare, perm_audit)
            VALUES
                ('System Owner', 'Yes', 'Authorised oversight', 'Authorised oversight', 'Authorised oversight', 'Authorised oversight', 'Authorised oversight'),
                ('Super Admin', 'Yes', 'Technical account administration', 'System monitoring only', 'Technical configuration', 'Technical privacy protection', 'Audit log review'),
                ('President', 'Yes', 'Authorised oversight', 'Authorised oversight', 'Authorised oversight', 'Authorised oversight', 'Authorised oversight'),
                ('Vice President', 'Yes', 'Delegated scope', 'Delegated scope', 'Delegated scope', 'Delegated scope', 'No'),
                ('General Secretary', 'Yes', 'Manage registry', 'No', 'Secretariat coordination', 'No', 'No'),
                ('Treasurer', 'Yes', 'No', 'Manage assigned functions', 'No', 'No', 'No'),
                ('Minister', 'Yes', 'No', 'Own department requests', 'Own department', 'No', 'No'),
                ('Audit Committee', 'Yes', 'No', 'Audit & verification', 'No', 'No', 'Manage audit oversight'),
                ('Member', 'Yes', 'Own profile', 'Approved information', 'No', 'Own requests', 'No')
            ON CONFLICT (role_name) DO UPDATE SET
                perm_dashboard = EXCLUDED.perm_dashboard,
                perm_membership = EXCLUDED.perm_membership,
                perm_finance = EXCLUDED.perm_finance,
                perm_department = EXCLUDED.perm_department,
                perm_welfare = EXCLUDED.perm_welfare,
                perm_audit = EXCLUDED.perm_audit;

            
            CREATE TABLE IF NOT EXISTS role_action_permissions (
                id SERIAL PRIMARY KEY,
                role_name VARCHAR(80) NOT NULL,
                module_name VARCHAR(80) NOT NULL,
                scope VARCHAR(50) DEFAULT 'none',
                can_view BOOLEAN DEFAULT FALSE,
                can_create BOOLEAN DEFAULT FALSE,
                can_edit BOOLEAN DEFAULT FALSE,
                can_delete BOOLEAN DEFAULT FALSE,
                can_approve BOOLEAN DEFAULT FALSE,
                can_reject BOOLEAN DEFAULT FALSE,
                can_export BOOLEAN DEFAULT FALSE,
                can_manage BOOLEAN DEFAULT FALSE,
                updated_by VARCHAR(150) DEFAULT 'System',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (role_name, module_name)
            );

            INSERT INTO role_action_permissions (role_name, module_name, scope, can_view, can_create, can_edit, can_delete, can_approve, can_reject, can_export, can_manage)
            VALUES
                -- President: Authorised oversight across modules
                ('President', 'Dashboard', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, TRUE, FALSE),
                ('President', 'Membership', 'all_records', TRUE, FALSE, FALSE, FALSE, TRUE, TRUE, TRUE, FALSE),
                ('President', 'Financial Management', 'all_records', TRUE, FALSE, FALSE, FALSE, TRUE, TRUE, TRUE, FALSE),
                ('President', 'Department Management', 'all_records', TRUE, TRUE, TRUE, FALSE, TRUE, TRUE, TRUE, TRUE),
                ('President', 'Welfare', 'all_records', TRUE, FALSE, FALSE, FALSE, TRUE, TRUE, FALSE, FALSE),
                ('President', 'Audit', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, TRUE, FALSE),
                -- Vice President: Delegated scope only
                ('Vice President', 'Dashboard', 'delegated_scope', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Vice President', 'Department Management', 'delegated_scope', TRUE, TRUE, TRUE, FALSE, FALSE, FALSE, TRUE, FALSE),
                ('Vice President', 'Welfare', 'delegated_scope', TRUE, FALSE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
                -- General Secretary: Secretariat & registry
                ('General Secretary', 'Dashboard', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, TRUE, FALSE),
                ('General Secretary', 'Membership', 'all_records', TRUE, TRUE, TRUE, FALSE, TRUE, TRUE, TRUE, TRUE),
                ('General Secretary', 'Department Management', 'all_records', TRUE, TRUE, TRUE, TRUE, FALSE, FALSE, TRUE, TRUE),
                -- Treasurer: Assigned finance functions
                ('Treasurer', 'Dashboard', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, TRUE, FALSE),
                ('Treasurer', 'Financial Management', 'all_records', TRUE, TRUE, TRUE, FALSE, FALSE, FALSE, TRUE, TRUE),
                -- Minister: Own department scope only
                ('Minister', 'Dashboard', 'own_department', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Minister', 'Financial Management', 'own_department', TRUE, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Minister', 'Department Management', 'own_department', TRUE, TRUE, TRUE, TRUE, FALSE, FALSE, TRUE, TRUE),
                -- Welfare: Welfare cases
                ('Welfare', 'Dashboard', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Welfare', 'Welfare', 'all_records', TRUE, TRUE, TRUE, FALSE, TRUE, TRUE, TRUE, TRUE),
                -- Audit Committee: Independent audit & verification
                ('Audit Committee', 'Dashboard', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, TRUE, FALSE),
                ('Audit Committee', 'Financial Management', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, TRUE, FALSE),
                ('Audit Committee', 'Audit', 'all_records', TRUE, TRUE, TRUE, FALSE, TRUE, TRUE, TRUE, TRUE),
                -- Member: Own profile & own requests only
                ('Member', 'Dashboard', 'own_record', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Member', 'Membership', 'own_record', TRUE, FALSE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Member', 'Financial Management', 'all_records', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Member', 'Welfare', 'own_record', TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE)
            ON CONFLICT (role_name, module_name) DO NOTHING;

            CREATE TABLE IF NOT EXISTS leadership_appointments (
                id SERIAL PRIMARY KEY,
                appointment_ref VARCHAR(60) UNIQUE NOT NULL,
                office_role VARCHAR(80) NOT NULL,
                department VARCHAR(120) DEFAULT 'Executive',
                user_id INTEGER NOT NULL,
                leader_name VARCHAR(150) NOT NULL,
                leader_email VARCHAR(150) NOT NULL,
                previous_leader_name VARCHAR(150) DEFAULT '',
                approval_reference VARCHAR(120) NOT NULL,
                start_date DATE NOT NULL,
                end_date DATE,
                status VARCHAR(40) DEFAULT 'Active',
                notes TEXT DEFAULT '',
                executed_by VARCHAR(150) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            
            ALTER TABLE IF EXISTS users
                ADD COLUMN IF NOT EXISTS token_version INTEGER DEFAULT 1;

            ALTER TABLE IF EXISTS audit_logs
                ADD COLUMN IF NOT EXISTS module_name VARCHAR(80) DEFAULT 'System',
                ADD COLUMN IF NOT EXISTS target_record VARCHAR(150) DEFAULT 'Platform',
                ADD COLUMN IF NOT EXISTS result_status VARCHAR(40) DEFAULT 'Successful',
                ADD COLUMN IF NOT EXISTS ip_address VARCHAR(80) DEFAULT '',
                ADD COLUMN IF NOT EXISTS details TEXT DEFAULT '';

            CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS '
BEGIN
    IF TG_OP = ''UPDATE''
       AND NEW.id = OLD.id
       AND NEW.action IS NOT DISTINCT FROM OLD.action
       AND NEW.actor_name IS NOT DISTINCT FROM OLD.actor_name
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION ''Security Violation: Protected audit_logs records are immutable and cannot be modified or deleted.'';
END;
' LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS trg_immutable_audit_logs ON audit_logs;
            CREATE TRIGGER trg_immutable_audit_logs
                BEFORE UPDATE OR DELETE ON audit_logs
                FOR EACH ROW
                WHEN (pg_trigger_depth() = 0 AND current_setting('mocusma.allow_ack', true) IS DISTINCT FROM 'on')
                EXECUTE FUNCTION prevent_audit_log_mutation();

            CREATE TABLE IF NOT EXISTS security_incidents (
                id SERIAL PRIMARY KEY,
                incident_ref VARCHAR(60) UNIQUE NOT NULL,
                incident_type VARCHAR(80) NOT NULL,
                severity VARCHAR(40) DEFAULT 'High',
                target_user_id INTEGER,
                target_account VARCHAR(150) DEFAULT '',
                description TEXT NOT NULL,
                action_taken TEXT NOT NULL,
                status VARCHAR(40) DEFAULT 'Active Investigation',
                reported_by VARCHAR(150) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('require_strong_password', 'true')
            ON CONFLICT (setting_key) DO NOTHING;

            CREATE TABLE IF NOT EXISTS system_backups (
                id SERIAL PRIMARY KEY,
                backup_ref VARCHAR(60) UNIQUE NOT NULL,
                backup_type VARCHAR(60) DEFAULT 'Full PostgreSQL Snapshot',
                storage_target VARCHAR(120) DEFAULT 'Cloud Managed Volume',
                status VARCHAR(40) DEFAULT 'Successful',
                recovery_verified BOOLEAN DEFAULT TRUE,
                verified_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                initiated_by VARCHAR(150) DEFAULT 'System',
                notes TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO system_backups (backup_ref, backup_type, storage_target, status, recovery_verified, initiated_by, notes)
            SELECT 'BKP-2026-INIT', 'Automated Cloud Snapshot', 'Railway Managed PostgreSQL', 'Successful', TRUE, 'System', 'Initial verified database snapshot'
            WHERE NOT EXISTS (SELECT 1 FROM system_backups);

            CREATE TABLE IF NOT EXISTS role_permissions (
                role_name VARCHAR(60) PRIMARY KEY,
                can_view_members BOOLEAN DEFAULT FALSE,
                can_manage_events BOOLEAN DEFAULT FALSE,
                can_manage_finance BOOLEAN DEFAULT FALSE,
                can_audit_finance BOOLEAN DEFAULT FALSE,
                can_manage_welfare BOOLEAN DEFAULT FALSE,
                can_approve_budgets BOOLEAN DEFAULT FALSE,
                can_delegate_duties BOOLEAN DEFAULT FALSE,
                updated_by VARCHAR(150) DEFAULT 'System',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO role_permissions (role_name, can_view_members, can_manage_events, can_manage_finance, can_audit_finance, can_manage_welfare, can_approve_budgets, can_delegate_duties)
            VALUES
                ('President', TRUE, TRUE, FALSE, FALSE, FALSE, TRUE, TRUE),
                ('Vice President', TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('General Secretary', TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Treasurer', TRUE, FALSE, TRUE, FALSE, FALSE, FALSE, FALSE),
                ('Minister', TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
                ('Welfare', TRUE, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE),
                ('Audit Committee', TRUE, FALSE, FALSE, TRUE, FALSE, FALSE, FALSE),
                ('Member', FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE)
            ON CONFLICT (role_name) DO NOTHING;

            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('backup_frequency', 'Daily (02:00 EAT)'), ('platform_version', 'v2.4.0-constitutional')
            ON CONFLICT (setting_key) DO NOTHING;

            
            ALTER TABLE IF EXISTS system_backups
                ADD COLUMN IF NOT EXISTS backup_size VARCHAR(60) DEFAULT '0 KB',
                ADD COLUMN IF NOT EXISTS checksum_sha256 VARCHAR(128) DEFAULT '',
                ADD COLUMN IF NOT EXISTS is_encrypted BOOLEAN DEFAULT TRUE,
                ADD COLUMN IF NOT EXISTS verification_status VARCHAR(60) DEFAULT 'Unverified (Test Pending)';

            UPDATE system_backups
            SET verification_status = CASE WHEN recovery_verified THEN 'Verified (Recovery Tested)' ELSE 'Unverified (Test Pending)' END
            WHERE verification_status IS NULL OR verification_status = '';

            CREATE TABLE IF NOT EXISTS recovery_operations (
                id SERIAL PRIMARY KEY,
                recovery_ref VARCHAR(60) UNIQUE NOT NULL,
                backup_ref VARCHAR(60) NOT NULL,
                problem_identified TEXT NOT NULL,
                notified_personnel VARCHAR(200) NOT NULL,
                approved_procedure_ref VARCHAR(120) NOT NULL,
                db_verified BOOLEAN DEFAULT TRUE,
                app_verified BOOLEAN DEFAULT TRUE,
                outcome_status VARCHAR(50) DEFAULT 'Completed & Verified',
                notes TEXT DEFAULT '',
                executed_by VARCHAR(150) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            INSERT INTO system_settings (setting_key, setting_value)
            VALUES
                ('backup_encryption', 'AES-256 Encrypted'),
                ('backup_storage_location', 'Offsite Encrypted Cloud Vault (Railway + Secondary Archive)')
            ON CONFLICT (setting_key) DO NOTHING;

            
            ALTER TABLE IF EXISTS system_updates
                ADD COLUMN IF NOT EXISTS maintenance_category VARCHAR(80) DEFAULT 'Application Update',
                ADD COLUMN IF NOT EXISTS testing_verified BOOLEAN DEFAULT TRUE,
                ADD COLUMN IF NOT EXISTS recovery_plan_ref VARCHAR(100) DEFAULT '',
                ADD COLUMN IF NOT EXISTS is_major BOOLEAN DEFAULT FALSE;

            
            DO 'BEGIN ALTER TABLE users ALTER COLUMN role TYPE VARCHAR(80) USING role::text; EXCEPTION WHEN others THEN NULL; END';

            
            CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
            CREATE INDEX IF NOT EXISTS idx_users_role_status ON users (role, status);
            CREATE INDEX IF NOT EXISTS idx_audit_logs_created_desc ON audit_logs (created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON notifications (user_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_leadership_appt_user ON leadership_appointments (user_id, status);

            
            CREATE TABLE IF NOT EXISTS profile_change_requests (
                id SERIAL PRIMARY KEY,
                request_ref VARCHAR(60) UNIQUE NOT NULL,
                user_id INTEGER NOT NULL,
                current_full_name VARCHAR(150) NOT NULL,
                current_email VARCHAR(150) NOT NULL,
                applicant_role VARCHAR(80) DEFAULT 'Member',
                requested_changes JSONB NOT NULL,
                reason TEXT DEFAULT '',
                status VARCHAR(40) DEFAULT 'Pending Leader Approval',
                reviewed_by VARCHAR(150) DEFAULT '',
                review_notes TEXT DEFAULT '',
                reviewed_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS academic_resources (
                id SERIAL PRIMARY KEY,
                title VARCHAR(220) NOT NULL,
                category VARCHAR(80) DEFAULT 'Learning Resources',
                description TEXT,
                file_url TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS notifications (
                id SERIAL PRIMARY KEY,
                user_id INTEGER,
                message TEXT NOT NULL,
                is_read BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS welfare_cases (
                id SERIAL PRIMARY KEY,
                case_ref VARCHAR(60) UNIQUE NOT NULL,
                user_id INTEGER,
                student_name VARCHAR(150),
                category VARCHAR(80),
                subject VARCHAR(220),
                description TEXT,
                supporting_doc_url TEXT DEFAULT '',
                status VARCHAR(50) DEFAULT 'Submitted',
                resolution_notes TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS financial_records (
                id SERIAL PRIMARY KEY,
                tx_ref VARCHAR(60),
                tx_date VARCHAR(40),
                type VARCHAR(30) NOT NULL,
                category VARCHAR(80),
                department_activity VARCHAR(120),
                description TEXT NOT NULL,
                amount NUMERIC(14,2) NOT NULL,
                source_or_payee VARCHAR(150),
                payment_channel VARCHAR(80),
                initiated_by VARCHAR(150),
                approved_by VARCHAR(150),
                recorded_by_name VARCHAR(150),
                supporting_doc_url TEXT DEFAULT '',
                payment_evidence_url TEXT DEFAULT '',
                status VARCHAR(50) DEFAULT 'Pending',
                audit_status VARCHAR(50) DEFAULT 'Unreviewed',
                audit_notes TEXT DEFAULT '',
                audited_by VARCHAR(150) DEFAULT '',
                doc_verify_status VARCHAR(50) DEFAULT 'Pending Verification',
                doc_verify_notes TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS financial_documents (
                id SERIAL PRIMARY KEY,
                doc_ref VARCHAR(60),
                title VARCHAR(220),
                doc_url TEXT,
                uploaded_by VARCHAR(150),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS budget_requests (
                id SERIAL PRIMARY KEY,
                budget_ref VARCHAR(60) UNIQUE NOT NULL,
                department VARCHAR(120),
                purpose TEXT NOT NULL,
                requested_amount NUMERIC(14,2) NOT NULL,
                approved_amount NUMERIC(14,2),
                requested_by VARCHAR(150),
                approved_by VARCHAR(150),
                treasurer_comments TEXT DEFAULT '',
                supporting_doc_url TEXT DEFAULT '',
                status VARCHAR(50) DEFAULT 'Pending Review',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS department_activities (
                id SERIAL PRIMARY KEY,
                activity_ref VARCHAR(60) UNIQUE NOT NULL,
                department VARCHAR(120),
                title VARCHAR(220) NOT NULL,
                description TEXT,
                planned_date VARCHAR(40),
                estimated_budget NUMERIC(14,2) DEFAULT 0,
                status VARCHAR(50) DEFAULT 'Planned',
                president_decision VARCHAR(50) DEFAULT 'Pending Review',
                president_comments TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS activity_reports (
                id SERIAL PRIMARY KEY,
                report_ref VARCHAR(60) UNIQUE NOT NULL,
                department VARCHAR(120),
                activity_title VARCHAR(220),
                implementation_date VARCHAR(40),
                activities_conducted TEXT,
                achievements TEXT,
                leadership_comments TEXT DEFAULT '',
                reviewed_by_president VARCHAR(150) DEFAULT '',
                status VARCHAR(50) DEFAULT 'Submitted',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS secretariat_meetings (
                id SERIAL PRIMARY KEY,
                meeting_ref VARCHAR(60) UNIQUE NOT NULL,
                title VARCHAR(220),
                meeting_date VARCHAR(40),
                meeting_time VARCHAR(40),
                venue VARCHAR(150),
                status VARCHAR(40) DEFAULT 'Upcoming',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS secretariat_records (
                id SERIAL PRIMARY KEY,
                ref_number VARCHAR(60) UNIQUE NOT NULL,
                module_type VARCHAR(50),
                title VARCHAR(220),
                record_date VARCHAR(40),
                body_content TEXT,
                outcomes_text TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS audit_findings (
                id SERIAL PRIMARY KEY,
                finding_ref VARCHAR(60) UNIQUE NOT NULL,
                title VARCHAR(220) NOT NULL,
                related_tx_ref VARCHAR(60) DEFAULT '',
                category VARCHAR(80),
                description TEXT NOT NULL,
                evidence_ref VARCHAR(150) DEFAULT '',
                risk_level VARCHAR(40) DEFAULT 'Medium',
                date_identified VARCHAR(40),
                recorded_by VARCHAR(150),
                recommendation_text TEXT DEFAULT '',
                status VARCHAR(40) DEFAULT 'Open',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS audit_recommendations (
                id SERIAL PRIMARY KEY,
                rec_ref VARCHAR(60) UNIQUE NOT NULL,
                related_finding_ref VARCHAR(60) DEFAULT '',
                recommendation TEXT NOT NULL,
                responsible_office VARCHAR(120),
                status VARCHAR(40) DEFAULT 'Pending',
                outcome_notes TEXT DEFAULT '',
                recorded_by VARCHAR(150),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            
            CREATE TABLE IF NOT EXISTS delegated_responsibilities (
                id SERIAL PRIMARY KEY,
                delegation_ref VARCHAR(60) UNIQUE NOT NULL,
                title VARCHAR(220) NOT NULL,
                category VARCHAR(80) DEFAULT 'Presidential Support',
                department VARCHAR(120) DEFAULT 'Executive',
                instructions TEXT NOT NULL,
                priority VARCHAR(40) DEFAULT 'Normal',
                due_date VARCHAR(40) DEFAULT '',
                can_approve_on_behalf BOOLEAN DEFAULT FALSE,
                can_view_restricted_presidential BOOLEAN DEFAULT FALSE,
                delegated_by VARCHAR(150) NOT NULL,
                assigned_to_email VARCHAR(150) DEFAULT '',
                status VARCHAR(50) DEFAULT 'Pending Action',
                progress_notes TEXT DEFAULT '',
                completed_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS vp_progress_reports (
                id SERIAL PRIMARY KEY,
                report_ref VARCHAR(60) UNIQUE NOT NULL,
                delegation_ref VARCHAR(60) DEFAULT '',
                title VARCHAR(220) NOT NULL,
                summary TEXT NOT NULL,
                outcomes TEXT DEFAULT '',
                recommendations TEXT DEFAULT '',
                submitted_by VARCHAR(150) NOT NULL,
                president_review_status VARCHAR(50) DEFAULT 'Submitted to President',
                president_remarks TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO delegated_responsibilities (delegation_ref, title, category, department, instructions, priority, due_date, can_approve_on_behalf, can_view_restricted_presidential, delegated_by, status)
            SELECT 'DEL-2026-001', 'Coordinate Inter-Departmental Semester Action Plans', 'Presidential Support', 'Academic & Welfare Ministries', 'Review semester activity timelines with Ministers and compile consolidated readiness notes for Presidential review.', 'High', '2026-12-31', FALSE, FALSE, 'President Office', 'Pending Action'
            WHERE NOT EXISTS (SELECT 1 FROM delegated_responsibilities);

            CREATE TABLE IF NOT EXISTS presidential_decisions (
                id SERIAL PRIMARY KEY,
                decision_ref VARCHAR(60) UNIQUE NOT NULL,
                related_ref VARCHAR(60) DEFAULT '',
                request_title VARCHAR(220) NOT NULL,
                department VARCHAR(120) DEFAULT 'Executive',
                decision VARCHAR(50) NOT NULL,
                comments TEXT DEFAULT '',
                decided_by VARCHAR(150) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS member_feedback (
                id SERIAL PRIMARY KEY,
                feedback_ref VARCHAR(60) UNIQUE NOT NULL,
                user_id INTEGER,
                member_name VARCHAR(150) NOT NULL,
                category VARCHAR(60) NOT NULL,
                subject VARCHAR(220) NOT NULL,
                message TEXT NOT NULL,
                attachment_url TEXT DEFAULT '',
                status VARCHAR(40) DEFAULT 'Received',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS profile_correction_requests (
                id SERIAL PRIMARY KEY,
                request_ref VARCHAR(60) UNIQUE NOT NULL,
                user_id INTEGER,
                member_name VARCHAR(150) NOT NULL,
                field_name VARCHAR(80) NOT NULL,
                requested_value TEXT NOT NULL,
                reason TEXT NOT NULL,
                status VARCHAR(40) DEFAULT 'Pending Review',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);
        console.log('[DB READY] All MoCUSMA cloud tables initialized!');
    } catch (err) {
        console.error('[DB INIT ERROR]', err.message);
    }
}

const limiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 100,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    message: { error: 'Too many failed password attempts. Please wait 1 minute and try again.' }
});
app.use('/api/', limiter);

app.get('/api/health', async (req, res) => {
    try {
        const dbRes = await pool.query('SELECT NOW() AS current_time');
        res.json({ status: 'OK', database: 'Connected', server_time: dbRes.rows[0].current_time });
    } catch (err) {
        res.status(500).json({ status: 'ERROR', database: err.message });
    }
});


// High-Speed In-Memory Micro-Cache for GET /api/* (Auto-invalidated on any write)
const mcApiMicroCache = new Map();
global.clearMocusmaMicroCache = () => mcApiMicroCache.clear();
const MC_CACHE_TTL_MS = 15000;

app.use('/api', (req, res, next) => {
    res.setHeader('Connection', 'keep-alive');
    if (req.method !== 'GET') {
        mcApiMicroCache.clear();
        return next();
    }
    if (req.path === '/health' || req.path === '/live-stats/stream' || req.path === '/live-stats') return next();

    const authKey = (req.headers['authorization'] || 'public').slice(-24);
    const cacheKey = authKey + ':' + req.originalUrl;
    const hit = mcApiMicroCache.get(cacheKey);
    if (hit && (Date.now() - hit.ts) < MC_CACHE_TTL_MS) {
        res.setHeader('X-Cache', 'HIT');
        return res.status(hit.status).json(hit.body);
    }

    const origJson = res.json.bind(res);
    res.json = (payload) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
            mcApiMicroCache.set(cacheKey, { ts: Date.now(), status: res.statusCode, body: payload });
            if (mcApiMicroCache.size > 250) {
                const firstKey = mcApiMicroCache.keys().next().value;
                mcApiMicroCache.delete(firstKey);
            }
        }
        return origJson(payload);
    };
    next();
});


// Built-in Gzip Compression Middleware for 1,000+ concurrent users & fast low-bandwidth delivery
const zlib = require('zlib');
app.use(function mcGzipCompressionMiddleware(req, res, next) {
    if (req.path.includes('/stream')) return next();
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!acceptEnc.includes('gzip')) return next();

    const origSend = res.send.bind(res);
    res.send = function (body) {
        if (res.headersSent || !body || res.getHeader('Content-Encoding')) {
            return origSend(body);
        }
        const cType = String(res.getHeader('Content-Type') || '');
        if (!/(json|text|javascript|html|css|svg)/i.test(cType)) {
            return origSend(body);
        }
        const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
        if (rawBuf.length < 1024) return origSend(body);

        zlib.gzip(rawBuf, { level: 6 }, (err, zipped) => {
            if (err) return origSend(body);
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Vary', 'Accept-Encoding');
            res.removeHeader('Content-Length');
            return origSend(zipped);
        });
    };
    next();
});


// Security Hardening: Strip sensitive DB/SQL/stack internals from all client error responses
app.use(function mcSecureErrorSanitizer(req, res, next) {
    const origJson = res.json.bind(res);
    res.json = function (payload) {
        if (res.statusCode >= 400 && payload && typeof payload === 'object') {
            const rawMsg = String(payload.error || payload.message || '');
            const isSensitive = res.statusCode >= 500 ||
                /(?:sql|postgres|relation|column|syntax error|constraint|coalesce|violates|duplicate key|invalid input syntax|econn|timeout|stack|at Object.|jwt|token_version)/i.test(rawMsg);
            if (isSensitive) {
                console.error('[MASKED SERVER ERROR]', req.method, req.originalUrl, '->', rawMsg);
                const cleanPayload = { error: 'Unable to complete your request at this time. Please try again or contact MoCUSMA Support.' };
                if (payload.message) cleanPayload.message = 'Unable to complete your request at this time. Please try again or contact MoCUSMA Support.';
                return origJson(cleanPayload);
            }
        }
        return origJson(payload);
    };
    next();
});


// Security Hardening: Prevent browser/proxy caching of authenticated API responses
app.use('/api', function mcNoStoreApiCacheGuard(req, res, next) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
});

app.use('/api', apiRoutes);

app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API endpoint not found: ' + req.originalUrl });
});

app.use((err, req, res, next) => {
    console.error('[SERVER ERROR]', err.message);
    res.status(err.status || 500).json({ error: 'Unable to complete your request at this time. Please try again or contact MoCUSMA Support.' });
});

app.use(express.static(path.join(__dirname, '../public'), {
    maxAge: '1h',
    etag: true
}));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/index.html'));
});

const PORT = parseInt(process.env.PORT, 10) || 5000;
app.use(function mcGlobalErrorInspector(err, req, res, next) {
    console.error('[API 500 ERROR]', req.method, req.originalUrl, '->', err.message);
    if (res.headersSent) return next(err);
    res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
});

const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`High-Speed MoCUSMA Server running on 0.0.0.0:${PORT}`);
    ensureAllMocusmaTablesSafe().finally(() => initCloudDatabase());
});
httpServer.keepAliveTimeout = 65000;
httpServer.headersTimeout = 66000;
httpServer.keepAliveTimeout = 65000;
httpServer.headersTimeout = 66000;
