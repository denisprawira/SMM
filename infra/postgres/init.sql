-- Runs once, when the Postgres volume is first created.
-- `relay_test` is the e2e harness's maintenance database: every e2e run connects to it only to
-- CREATE/DROP its own throwaway database (relay_test_<pid>_<random>), so parallel runs never share state.
CREATE DATABASE relay_test OWNER relay;
