import Foundation
import Contacts
import AppKit

enum ContactsBridge {
    private static let store = CNContactStore()

    /// Allowed or not, without a popup: macOS asks only when the person turns
    /// Contacts on in the menu (MacPermission.ask), never mid-task.
    private static func ensureContactsAccess() async -> Bool {
        MacPermission.contacts.state == .allowed
    }

    static func search(params: [String: Any]) async -> Any {
        let query = params["query"] as? String ?? ""

        guard await ensureContactsAccess() else {
            return ["error": MacPermission.contacts.missing]
        }

        let keysToFetch: [CNKeyDescriptor] = [
            CNContactGivenNameKey as CNKeyDescriptor,
            CNContactFamilyNameKey as CNKeyDescriptor,
            CNContactEmailAddressesKey as CNKeyDescriptor,
            CNContactPhoneNumbersKey as CNKeyDescriptor,
            CNContactOrganizationNameKey as CNKeyDescriptor,
            CNContactJobTitleKey as CNKeyDescriptor,
        ]

        let request = CNContactFetchRequest(keysToFetch: keysToFetch)
        if !query.isEmpty {
            request.predicate = CNContact.predicateForContacts(matchingName: query)
        }

        var results: [[String: Any]] = []
        do {
            try store.enumerateContacts(with: request) { contact, stop in
                if results.count >= 50 { stop.pointee = true; return }
                results.append([
                    "name": "\(contact.givenName) \(contact.familyName)".trimmingCharacters(in: .whitespaces),
                    "email": contact.emailAddresses.first?.value as String? ?? "",
                    "phone": contact.phoneNumbers.first?.value.stringValue ?? "",
                    "company": contact.organizationName,
                    "title": contact.jobTitle,
                ])
            }
        } catch {
            return ["error": error.localizedDescription]
        }

        return results
    }

    /// Every contact, whole, for Closedhand to keep like any connection
    /// (lib/services/mac-sources.js) and to put names to the numbers and
    /// addresses Messages shows: each name, nickname, company, job, every
    /// email, phone and address with its label, birthday and web address.
    /// A person kept on more than one account (iCloud and Google, say) comes
    /// once, as Contacts shows them.
    static func list(params: [String: Any]) async -> Any {
        guard await ensureContactsAccess() else { return ["error": MacPermission.contacts.missing] }
        let keys: [CNKeyDescriptor] = [
            CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
            CNContactIdentifierKey as CNKeyDescriptor, CNContactTypeKey as CNKeyDescriptor,
            CNContactGivenNameKey as CNKeyDescriptor, CNContactFamilyNameKey as CNKeyDescriptor,
            CNContactNicknameKey as CNKeyDescriptor, CNContactOrganizationNameKey as CNKeyDescriptor,
            CNContactDepartmentNameKey as CNKeyDescriptor, CNContactJobTitleKey as CNKeyDescriptor,
            CNContactEmailAddressesKey as CNKeyDescriptor, CNContactPhoneNumbersKey as CNKeyDescriptor,
            CNContactPostalAddressesKey as CNKeyDescriptor, CNContactBirthdayKey as CNKeyDescriptor,
            CNContactUrlAddressesKey as CNKeyDescriptor,
        ]
        let request = CNContactFetchRequest(keysToFetch: keys)
        request.unifyResults = true
        let label = { (l: String?) in l.map { CNLabeledValue<NSString>.localizedString(forLabel: $0) } ?? "" }
        var all: [[String: Any]] = []
        do {
            try store.enumerateContacts(with: request) { c, _ in
                let name = CNContactFormatter.string(from: c, style: .fullName) ?? ""
                var birthday = ""
                if let b = c.birthday, let month = b.month, let day = b.day {
                    birthday = b.year.map { String(format: "%04d-%02d-%02d", $0, month, day) } ?? String(format: "--%02d-%02d", month, day)
                }
                all.append([
                    "id": c.identifier,
                    "name": name.isEmpty ? c.organizationName : name,
                    "given": c.givenName, "family": c.familyName, "nickname": c.nickname,
                    "company": c.organizationName, "department": c.departmentName, "title": c.jobTitle,
                    "emails": c.emailAddresses.map { ["label": label($0.label), "value": $0.value as String] },
                    "phones": c.phoneNumbers.map { ["label": label($0.label), "value": $0.value.stringValue] },
                    "addresses": c.postalAddresses.map { ["label": label($0.label), "value": CNPostalAddressFormatter.string(from: $0.value, style: .mailingAddress)] },
                    "birthday": birthday,
                    "urls": c.urlAddresses.map { $0.value as String },
                ])
            }
        } catch {
            return ["error": error.localizedDescription]
        }
        return all
    }
}
