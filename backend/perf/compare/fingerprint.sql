-- What the comparison's two databases must agree on before any load: how many
-- rows of everything the workload reads, and how they are spread over the
-- doctors. Ids are random and dates are relative to "now", so neither is here.
SELECT 'patients', count(*)::text FROM patients
UNION ALL SELECT 'appointments', count(*)::text FROM appointments
UNION ALL SELECT 'medical_records', count(*)::text FROM medical_records
UNION ALL SELECT 'prescriptions', count(*)::text FROM prescriptions
UNION ALL SELECT 'lab_orders', count(*)::text FROM lab_orders
UNION ALL SELECT 'notifications', count(*)::text FROM notifications
UNION ALL SELECT 'conversations', count(*)::text FROM conversations
UNION ALL SELECT 'messages', count(*)::text FROM messages
UNION ALL SELECT 'audit_events', count(*)::text FROM audit_events
UNION ALL SELECT 'medications', count(*)::text FROM medications
UNION ALL SELECT 'lab_test_catalogue', count(*)::text FROM lab_test_catalogue
UNION ALL SELECT 'users', count(*)::text FROM users
UNION ALL SELECT 'appointments ' || status, count(*)::text FROM appointments GROUP BY status
UNION ALL SELECT u.email::text, concat_ws(' ',
  (SELECT count(*) FROM patients p WHERE p.assigned_doctor_id = d.id),
  (SELECT count(*) FROM appointments a WHERE a.doctor_id = d.id),
  (SELECT count(*) FROM medical_records r WHERE r.doctor_id = d.id),
  (SELECT count(*) FROM prescriptions x WHERE x.prescribing_doctor_id = d.id),
  (SELECT count(*) FROM lab_orders l WHERE l.ordered_by = d.id),
  (SELECT count(*) FROM notifications n WHERE n.recipient_id = u.id),
  (SELECT count(*) FROM notifications n WHERE n.recipient_id = u.id AND n.read_at IS NULL AND NOT n.archived),
  (SELECT count(*) FROM conversation_participants c WHERE c.user_id = u.id))
  FROM doctors d JOIN users u ON u.id = d.user_id
ORDER BY 1;
