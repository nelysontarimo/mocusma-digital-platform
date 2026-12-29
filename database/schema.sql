-- 1. Define Roles for RBAC
CREATE TYPE user_role AS ENUM (
    'Public Visitor', 'Member', 'Minister', 'General Secretary', 
    'Treasurer', 'President', 'Vice President', 'Super Admin', 'Audit Committee'
);

-- 2. Users & Membership Table
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    membership_number VARCHAR(20) UNIQUE NOT NULL,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(100) UNIQUE NOT NULL,
    program VARCHAR(100) NOT NULL,
    year_of_study INT NOT NULL,
    password_hash TEXT NOT NULL,
    role user_role DEFAULT 'Member',
    status VARCHAR(20) DEFAULT 'Pending',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 3. Official Announcements Table
CREATE TABLE announcements (
    id SERIAL PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    content TEXT NOT NULL,
    target_group VARCHAR(50) DEFAULT 'All',
    approved_by INT REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 4. Student Welfare Requests Table
CREATE TABLE welfare_requests (
    id SERIAL PRIMARY KEY,
    tracking_code VARCHAR(20) UNIQUE NOT NULL,
    user_id INT REFERENCES users(id),
    category VARCHAR(50) NOT NULL,
    description TEXT NOT NULL,
    status VARCHAR(30) DEFAULT 'Submitted',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 5. Financial Accountability Table
CREATE TABLE financial_records (
    id SERIAL PRIMARY KEY,
    transaction_code VARCHAR(30) UNIQUE NOT NULL,
    type VARCHAR(20) CHECK (type IN ('Income', 'Expense')),
    amount DECIMAL(12,2) NOT NULL,
    description TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'Pending',
    initiated_by INT REFERENCES users(id),
    approved_by INT REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
