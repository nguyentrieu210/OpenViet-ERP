# SPEC 013 — HRM and payroll

## Boundary (FR-001)

Employees link to company directories. Attendance records link to an employee. A leave request requires a positive integer number of days within its inclusive date interval. A request can cover fewer days than the interval. Only an independent approver may approve it when an approval policy applies. Without a configured policy, SPEC 045 lets the maker confirm the request directly. Direct submission and cancellation cannot skip the workflow. Payroll access also requires the payroll role except for administrators. A pay slip is unique by employee and period. Compute base from units times rate, add allowance then subtract deduction. Reject negative net. Attendance import, insurance and tax calculation are outside this version.

## Records (FR-002)

| Module | Document | Required input |
| --- | --- | --- |
| erp-core | Branch | branch_code, branch_name |
| erp-core | JobTitle | job_title_code, job_title_name |
| erp-core | Department | department_code, department_name |
| erp-core | Employee | employee_code, full_name, employment_type |
| hrm | LeaveRequest | employee, leave_type, from_date, to_date, days, reason |
| hrm | AttendanceLog | employee, work_date, status |
| payroll | PaySlip | employee, period, basis, units, rate, allowance, deduction |

## Access and lifecycle (FR-003)

Enforce tenant, company, module and document permissions in the application service. For records with an approval workflow, the creator cannot approve and writes must use the current version. Keep the original history after cancellation.

## ERP 005 (FR-004)
Use one daily attendance status per employee and work date. Do not record attendance before an employee's specified start date. Compare active links by UUID, document number and public unique codes of the same employee. Apply the same identity rule to employee and pay period. Cancellation releases the pay period. Existing records are not rewritten. Retain stable employee codes and reconcile legacy conflicts before any rollout.
